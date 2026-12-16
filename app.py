import os
import re
import sys
import json
import time
from flask import Flask, render_template, jsonify, request, Response, stream_with_context
from dotenv import load_dotenv
from langchain_groq import ChatGroq
from groq import RateLimitError
from langchain_pinecone import PineconeVectorStore
from langchain_core.prompts import ChatPromptTemplate
try:
    from langchain.chains.combine_documents import create_stuff_documents_chain
    from langchain.chains import create_retrieval_chain
except ImportError:
    from langchain_classic.chains.combine_documents import create_stuff_documents_chain
    from langchain_classic.chains import create_retrieval_chain

from src.helper import download_hugging_face_embeddings
from src.prompt import system_prompt, condense_question_prompt, NOT_FOUND_MESSAGE, CLARIFY_MESSAGE
from src.logger import logger
from src.exception import MedicalBotException

# Load environment variables
load_dotenv()

# Normalize environment keys
PINECONE_API_KEY = os.getenv("PINECONE_API_KEY") 
GROQ_API_KEY = os.getenv("GROQ_API_KEY")
HUGGINGFACEHUB_API_TOKEN = os.getenv("HUGGINGFACEHUB_API_TOKEN") or os.getenv("HF_TOKEN")

if not PINECONE_API_KEY:
    logger.critical("PINECONE_API_KEY or 'pinecone' key missing from .env file.")
    raise ValueError("PINECONE_API_KEY or 'pinecone' key not found in .env file.")
if not GROQ_API_KEY:
    logger.critical("GROQ_API_KEY or 'Groq_API_KEY' missing from .env file.")
    raise ValueError("GROQ_API_KEY or 'Groq_API_KEY' not found in .env file.")

os.environ["PINECONE_API_KEY"] = PINECONE_API_KEY
os.environ["GROQ_API_KEY"] = GROQ_API_KEY
if HUGGINGFACEHUB_API_TOKEN:
    os.environ["HUGGINGFACEHUB_API_TOKEN"] = HUGGINGFACEHUB_API_TOKEN

INDEX_NAME = "medical-chatbot"
MODEL_NAME = "Groq (Qwen 3.8-27B)"

app = Flask(__name__)

# Global RAG chain container
rag_chain = None
# Small LLM call that turns follow-up questions into standalone ones
condense_llm = None

HISTORY_MESSAGES = 4         # last 2 question/answer pairs are used to understand follow-ups
HISTORY_CHARS_PER_MESSAGE = 600


def init_rag_system():
    global rag_chain, condense_llm
    logger.info("Initializing Medical RAG System...")
    try:
        logger.info("Loading Hugging Face embeddings...")
        embeddings = download_hugging_face_embeddings()

        logger.info(f"Connecting to Pinecone index: '{INDEX_NAME}'...")
        vectorstore = PineconeVectorStore.from_existing_index(
            index_name=INDEX_NAME,
            embedding=embeddings
        )
        retriever = vectorstore.as_retriever(
            search_type="similarity",
            search_kwargs={"k": 5}
        )

        logger.info(f"Initializing Groq LLM ({MODEL_NAME})...")
        llm = ChatGroq(
            groq_api_key=GROQ_API_KEY,
            model_name="qwen/qwen3.8-27b",
            temperature=0.3,
            max_tokens=600,
            max_retries=4  # Groq free tier has a low tokens-per-minute limit; retry 429s with backoff
        )

        prompt = ChatPromptTemplate.from_messages([
            ("system", system_prompt),
            ("human", "{input}"),
        ])

        condense_llm = ChatGroq(
            groq_api_key=GROQ_API_KEY,
            model_name="qwen/qwen3.8-27b",
            temperature=0,
            max_tokens=120,
            max_retries=4
        )

        question_answer_chain = create_stuff_documents_chain(llm, prompt)
        rag_chain = create_retrieval_chain(retriever, question_answer_chain)
        logger.info("Medical RAG Pipeline initialized successfully and ready to serve queries.")
    except Exception as e:
        logger.error(f"Failed to initialize RAG pipeline: {str(e)}")
        raise MedicalBotException(e, sys)


# Eager initialization for production WSGI servers (e.g. Gunicorn on Render)
try:
    init_rag_system()
except Exception as e:
    logger.warning(f"RAG startup deferred or failed during import: {e}")


_META_OPENER = re.compile(
    # "Based on the provided medical knowledge, (here is ...:)"
    r"^\s*(?:(?:based on|according to|from)\s+(?:the\s+)?(?:provided|given|available|reference)\b[^:\n]*?[,:]\s*"
    r"(?:here\s+is[^:\n]*:\s*)?"
    # "Here is the ... guidance for burns based on the provided medical information:"
    r"|here(?:'s|\s+is|\s+are)\b[^:\n]*?\b(?:based on|according to|from)\s+(?:the\s+)?"
    r"(?:provided|given|available|reference)\b[^:\n]*:\s*)",
    re.IGNORECASE,
)


_META_REFERENCE = re.compile(
    r"\bthe (?:provided|given|available) (?:reference material|reference|medical knowledge|medical reference|information|text|context)\b",
    re.IGNORECASE,
)


def strip_meta_opener(answer: str) -> str:
    """
    Removes a leading 'Based on the provided ...,' phrase that the model sometimes adds despite the prompt,
    and refers to the source as 'the book' instead of 'the provided reference material'.
    """
    cleaned = _META_OPENER.sub("", answer, count=1)
    cleaned = _META_REFERENCE.sub(lambda m: "The book" if m.group(0)[0] == "T" else "the book", cleaned)
    if cleaned and cleaned != answer:
        cleaned = cleaned[0].upper() + cleaned[1:]
    return cleaned or answer


def parse_history(raw) -> list:
    """
    Validates the chat history sent by the client: a list of {role: 'user'|'assistant', content: str}.
    Keeps only the last HISTORY_MESSAGES entries, each truncated.
    """
    if not isinstance(raw, list):
        return []
    history = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        role = item.get("role")
        content = item.get("content")
        if role not in ("user", "assistant") or not isinstance(content, str) or not content.strip():
            continue
        history.append({"role": role, "content": content.strip()[:HISTORY_CHARS_PER_MESSAGE]})
    return history[-HISTORY_MESSAGES:]


_THINK_BLOCK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)


def make_standalone_question(question: str, history: list) -> str:
    """
    Turns a follow-up like 'uska ilaaj kya hai?' into a standalone question using the recent history.
    Falls back to the original question if there is no history or the rewrite fails (rate limits included).
    """
    if not history or condense_llm is None:
        return question
    transcript = "\n".join(
        f"{'User' if m['role'] == 'user' else 'Assistant'}: {m['content']}" for m in history
    )
    try:
        result = condense_llm.invoke([
            ("system", condense_question_prompt),
            ("human", f"Conversation:\n{transcript}\n\nLatest message: {question}\n\nStandalone question:"),
        ])
        rewritten = _THINK_BLOCK.sub("", getattr(result, "content", "") or "").strip()
        rewritten = rewritten.splitlines()[0].strip().strip('"').strip() if rewritten else ""
        if not rewritten or len(rewritten) > 400:
            return question
        logger.info(f"Follow-up rewritten: '{question[:80]}' -> '{rewritten[:120]}'")
        return rewritten
    except Exception as e:
        logger.warning(f"Could not rewrite follow-up question, using it as-is: {e}")
        return question


class StreamCleaner:
    """
    Applies the same cleanup as strip_meta_opener() to a token stream.

    - A leading 'Based on the provided ...,' opener is buffered and removed before anything is sent.
      Buffering only happens when the answer starts with a word that can begin such an opener.
    - 'the provided reference material' -> 'the book' is applied to a sliding window, holding back
      the last HOLDBACK characters so a phrase split across tokens is still caught.
    """
    HOLDBACK = 80  # longer than any phrase _META_REFERENCE can match
    OPENER_WORDS = ("based", "according", "from", "here")

    def __init__(self):
        self.started = False   # opener check finished
        self.pending = ""      # text received but not yet sent
        self.sent = ""         # text already sent to the client

    @staticmethod
    def _to_book(match):
        return "The book" if match.group(0)[0] == "T" else "the book"

    def _opener_possible(self, text):
        head = text.lstrip().lower()
        return any(w.startswith(head) or head.startswith(w) for w in self.OPENER_WORDS) if head else True

    def _check_opener(self, final):
        """Returns True once the opener question is settled (and removes the opener if present)."""
        if not final and self._opener_possible(self.pending) and "\n" not in self.pending and len(self.pending) < 300:
            return False  # may still be an opener: wait for more text
        m = _META_OPENER.match(self.pending)
        if m:
            rest = self.pending[m.end():]
            if not rest.strip():
                if not final and len(self.pending) < 300:
                    return False  # only the opener so far: wait for the real content
                return True  # answer is nothing but an opener: keep it, like strip_meta_opener()
            self.pending = rest[0].upper() + rest[1:]
        return True

    def _emit(self, final):
        cut = len(self.pending) if final else len(self.pending) - self.HOLDBACK
        if cut <= 0:
            return ""
        # Never split a phrase that _META_REFERENCE would replace.
        for m in _META_REFERENCE.finditer(self.pending):
            if m.start() < cut < m.end():
                cut = m.start()
        head, self.pending = self.pending[:cut], self.pending[cut:]
        out = _META_REFERENCE.sub(self._to_book, head)
        self.sent += out
        return out

    def feed(self, token: str) -> str:
        self.pending += token
        if not self.started:
            if not self._check_opener(final=False):
                return ""
            self.started = True
        return self._emit(final=False)

    def flush(self) -> str:
        if not self.started:
            self._check_opener(final=True)
            self.started = True
        return self._emit(final=True)


def sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def is_uncited_answer(answer: str) -> bool:
    """
    True for answers that must not show citations: 'not in the book' refusals and clarification questions.
    The retrieved pages are unrelated to those answers.
    """
    text = answer.lower()
    markers = (NOT_FOUND_MESSAGE, CLARIFY_MESSAGE.split("?")[0])
    return any(m.rstrip(".?").lower() in text for m in markers)


def extract_sources(docs, excerpt_len=220):
    """
    Converts retrieved documents into citation entries: one per page, in retrieval order.
    """
    sources = []
    seen_pages = set()
    for doc in docs:
        meta = getattr(doc, "metadata", {}) or {}
        page = meta.get("page_label")
        if page is None and meta.get("page") is not None:
            try:
                page = int(float(meta["page"])) + 1
            except (TypeError, ValueError):
                page = meta["page"]
        page = str(page) if page is not None else "?"
        if page in seen_pages:
            continue
        seen_pages.add(page)

        text = " ".join((getattr(doc, "page_content", "") or "").split())
        excerpt = text[:excerpt_len] + ("…" if len(text) > excerpt_len else "")
        sources.append({
            "page": page,
            "source": os.path.basename(str(meta.get("source", ""))),
            "excerpt": excerpt,
        })
    return sources


@app.route("/")
def index():
    logger.info("Serving chat interface homepage.")
    return render_template("chat.html")


@app.route("/get", methods=["GET", "POST"])
def chat():
    """
    Primary endpoint supporting both AJAX JSON queries and form data submissions.
    """
    global rag_chain
    start_time = time.time()

    history = []
    if request.is_json:
        user_input = request.json.get("msg", "").strip()
        history = parse_history(request.json.get("history"))
    else:
        user_input = request.form.get("msg", "").strip()

    if not user_input:
        logger.warning("Empty message received on /get endpoint.")
        return jsonify({"error": "Empty message received."}), 400

    if rag_chain is None:
        try:
            logger.info("RAG chain uninitialized, attempting lazy initialization...")
            init_rag_system()
        except Exception as e:
            logger.error(f"RAG initialization failed: {e}")
            return jsonify({"error": "Medical assistant is currently initializing. Please try again shortly."}), 503

    logger.info(f"Received user query: '{user_input[:80]}...' (length: {len(user_input)})")

    try:
        question = make_standalone_question(user_input, history)
        response = rag_chain.invoke({"input": question})
        answer = response.get("answer", "I could not locate sufficient medical literature to answer this inquiry.")
        answer = strip_meta_opener(answer)

        # No citations for refusals or clarification questions: the retrieved pages are unrelated.
        if is_uncited_answer(answer):
            sources = []
        else:
            sources = extract_sources(response.get("context", []))

        elapsed = round(time.time() - start_time, 2)
        logger.info(f"Query answered successfully in {elapsed}s.")

        return jsonify({
            "answer": answer,
            "sources": sources,
            "standalone_question": question,
            "response_time": elapsed
        })
    except RateLimitError as e:
        elapsed = round(time.time() - start_time, 2)
        logger.warning(f"Groq rate limit hit after {elapsed}s: {str(e)}")
        return jsonify({"error": "Too many questions in a short time. Please wait a few seconds and try again."}), 429
    except Exception as e:
        elapsed = round(time.time() - start_time, 2)
        logger.error(f"Error during RAG inference after {elapsed}s: {str(e)}")
        exc = MedicalBotException(e, sys)
        return jsonify({"error": "An error occurred while searching the reference book. Please try again."}), 500


@app.route("/stream", methods=["POST"])
def stream_chat():
    """
    Streams the answer as Server-Sent Events.
    Events: 'token' {text}, then 'sources' {sources}, then 'done' {answer, response_time};
    or 'error' {error} if something fails.
    """
    global rag_chain
    start_time = time.time()

    payload = request.get_json(silent=True) or {}
    user_input = (payload.get("msg") or request.form.get("msg", "")).strip()
    history = parse_history(payload.get("history"))
    if not user_input:
        return jsonify({"error": "Empty message received."}), 400

    if rag_chain is None:
        try:
            init_rag_system()
        except Exception as e:
            logger.error(f"RAG initialization failed: {e}")
            return jsonify({"error": "Medical assistant is currently initializing. Please try again shortly."}), 503

    logger.info(f"Received streaming query: '{user_input[:80]}...' (length: {len(user_input)})")

    def generate():
        cleaner = StreamCleaner()
        context_docs = []
        try:
            question = make_standalone_question(user_input, history)
            for chunk in rag_chain.stream({"input": question}):
                if "context" in chunk:
                    context_docs = chunk["context"]
                token = chunk.get("answer")
                if token:
                    out = cleaner.feed(token)
                    if out:
                        yield sse("token", {"text": out})
            tail = cleaner.flush()
            if tail:
                yield sse("token", {"text": tail})

            answer = cleaner.sent.strip() or NOT_FOUND_MESSAGE
            # Same rule as /get: no citations for refusals or clarification questions.
            if is_uncited_answer(answer):
                sources = []
            else:
                sources = extract_sources(context_docs)
            yield sse("sources", {"sources": sources})

            elapsed = round(time.time() - start_time, 2)
            logger.info(f"Streaming query answered in {elapsed}s.")
            yield sse("done", {"answer": answer, "standalone_question": question, "response_time": elapsed})
        except RateLimitError as e:
            logger.warning(f"Groq rate limit hit while streaming: {str(e)}")
            yield sse("error", {"error": "Too many questions in a short time. Please wait a few seconds and try again."})
        except Exception as e:
            logger.error(f"Error during streaming RAG inference: {str(e)}")
            MedicalBotException(e, sys)
            yield sse("error", {"error": "An error occurred while searching the reference book. Please try again."})

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.route("/api/status", methods=["GET"])
def status():
    """
    Health check endpoint for service monitoring.
    """
    is_ready = rag_chain is not None
    return jsonify({
        "status": "online" if is_ready else "initializing",
        "service": "MediBot AI Assistant",
        "rag_ready": is_ready
    })


@app.errorhandler(404)
def not_found_error(error):
    logger.warning(f"404 Not Found: {request.url}")
    return jsonify({"error": "Resource not found"}), 404


@app.errorhandler(500)
def internal_error(error):
    logger.error(f"500 Internal Server Error: {error}")
    return jsonify({"error": "Internal server error"}), 500


if __name__ == "__main__":
    try:
        if rag_chain is None:
            init_rag_system()
        port = int(os.environ.get("PORT", 5003))
        logger.info(f"Starting Flask application on 0.0.0.0:{port} ...")
        app.run(host="0.0.0.0", port=port, debug=False)
    except Exception as e:
        logger.critical(f"Application failed to start: {str(e)}")
