# MediBot AI — Medical RAG Chatbot

**Live Demo: https://sunil-medibot.onrender.com**

> Hosted on Render's free tier, which sleeps when idle. The first visit after a while can take ~50 seconds to wake up; after that it responds normally.

![MediBot answering a question about anemia, streaming the answer word by word](docs/demo.gif)

An intelligent medical assistant web app built with **Flask**, **LangChain**, **HuggingFace Embeddings**, **Pinecone** and **Groq LLM**. It uses **Retrieval-Augmented Generation (RAG)** to answer clinical questions grounded in medical textbook content.

## 🌟 Features

- **Document ingestion & chunking**: Splits medical textbooks (`.pdf`) into semantic chunks with LangChain's `PyPDFLoader` and `RecursiveCharacterTextSplitter`.
- **Dense vector embeddings**: 384-dimensional embeddings from `sentence-transformers/all-MiniLM-L6-v2`, run locally with [fastembed](https://github.com/qdrant/fastembed) (ONNX Runtime, no PyTorch, ~250 MB RAM for the whole app).
- **Pinecone vector store**: Serverless Pinecone index (`medical-chatbot`) for low-latency cosine similarity search.
- **Groq LLM reasoning**: Fast clinical responses via Groq's inference engine.
- **Grounded answers**: Responses stick to retrieved context, with automatic medical safety disclaimers.
- **Follow-up questions**: Understands follow-ups such as "uska ilaaj kya hai?" using the last few messages.
- **Modern web UI**: Dark-mode interface with streaming answers, saved recent chats, and starter question chips.

---

## 📸 Screenshots

| Desktop | Mobile |
| :---: | :---: |
| <img src="docs/screenshots/desktop-answer.png" alt="Desktop: full answer about asthma" width="560"><br>Full answer to "What is asthma and how is it treated?" | <img src="docs/screenshots/mobile-answer.png" alt="Mobile: burns answer with emergency strip" width="220"><br>Burns quick inquiry on a phone, with the emergency call strip |

| Welcome screen | Out-of-scope question |
| :---: | :---: |
| <img src="docs/screenshots/desktop-home.png" alt="Desktop: welcome screen and sidebar" width="400"><br>Book details, recent chats and quick inquiries | <img src="docs/screenshots/refuse.png" alt="Desktop: refusal for a question outside the book" width="400"><br>Questions outside the book are refused instead of guessed |

---

## 🏛️ Architecture

```
[ dataset/Medical_book.pdf ]
            │
            ▼ (LangChain PyPDFLoader)
    [ Document Chunks ]
            │
            ▼ (all-MiniLM-L6-v2 via fastembed)
   [ 384-dim Dense Vectors ]
            │
            ▼ (store_index.py)
   [ Pinecone Vector Store ] (Index: medical-chatbot)
            │
            ▲ (Cosine Similarity Search)
            │
[ User Query via Flask UI ] ──► [ LangChain Retrieval Chain ] ──► [ Groq LLM ] ──► [ Answer ]
```

---

## 📁 Project Structure

```
.
├── dataset/
│   └── Medical_book.pdf      # Medical reference textbook
├── src/
│   ├── __init__.py
│   ├── logger.py             # Rotating logging setup (writes to logs/)
│   ├── exception.py          # Custom exception with traceback details
│   ├── helper.py             # PDF loader, text splitter, embeddings
│   └── prompt.py             # Clinical prompt template with safety rules
├── static/                   # CSS and JS for the chat UI
├── templates/
│   └── chat.html             # Chat interface
├── app.py                    # Flask app & RAG query API
├── store_index.py            # Builds the Pinecone index and ingests vectors
├── test_rag.py               # End-to-end RAG check
├── requirements.txt          # Runtime dependencies (fastembed, no PyTorch)
├── requirements-local.txt    # Optional: adds sentence-transformers (PyTorch)
├── gunicorn.conf.py          # Production server settings (Render free tier)
├── render.yaml               # Render Blueprint
├── setup.py
└── LICENSE                   # MPL-2.0
```

---

## ⚙️ Setup

### 1. Clone
```bash
git clone https://github.com/sunil-gohel/medibot-ai.git
cd medibot-ai
```

### 2. Create a virtual environment & install dependencies
```bash
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

### 3. Configure environment variables
Create a `.env` file in the project root:
```env
PINECONE_API_KEY="your-pinecone-api-key"
GROQ_API_KEY="your-groq-api-key"
```
- Pinecone: [app.pinecone.io](https://app.pinecone.io)
- Groq: [console.groq.com](https://console.groq.com)

No HuggingFace token is needed: embeddings run locally with fastembed. The model (~90 MB) is downloaded once into `.fastembed_cache/` on first use.

### 4. (Optional) Other embedding backends
fastembed, sentence-transformers and the HuggingFace Inference API all produce the same vectors for this model, so any of them works with the same Pinecone index. Pick one with `EMBEDDINGS_MODE` in `.env`:

| `EMBEDDINGS_MODE` | Backend | Needs |
| :--- | :--- | :--- |
| `fastembed` (default) | ONNX Runtime | nothing extra |
| `local` | sentence-transformers (PyTorch, ~1 GB) | `pip install -r requirements-local.txt` |
| `api` | HuggingFace Inference API | `HUGGINGFACEHUB_API_TOKEN` and API credits |

---

## 🚀 Run

### Step 1: Ingest data into Pinecone
```bash
# First 50 pages (quick test)
python store_index.py --max-pages 50

# All pages
python store_index.py --max-pages 0

# Continue after an earlier partial run (e.g. after --max-pages 50), without duplicating vectors
python store_index.py --max-pages 0 --start-page 50
```
> Each run adds new vectors, so re-running over pages that are already indexed creates duplicates.

### Step 2: Start the app
```bash
# Development server
python app.py

# Production-style (same as Render): one worker, threads for streaming
PORT=5003 gunicorn app:app -c gunicorn.conf.py
```

### Step 3: Open the chatbot
Go to `http://127.0.0.1:5003` (or the port set in the `PORT` environment variable).

---

## ☁️ Deploy on Render (free tier)

The repo includes `render.yaml` (a Render Blueprint) and `gunicorn.conf.py`, tuned for Render's free plan (512 MB RAM):

- **Embeddings**: fastembed instead of PyTorch. The whole app measured ~250 MB at peak while streaming answers.
- **Server**: `gunicorn app:app -c gunicorn.conf.py`. One worker, so the model loads once, plus 4 threads so a streaming answer does not block other requests. Timeout is 120 s.
- **Build**: installs `requirements.txt` and downloads the embedding model during the build, so it isn't downloaded on every start.
- **Python**: 3.11 (`PYTHON_VERSION` in `render.yaml`, and `.python-version`).
- **Health check**: `/api/status`.

Set `PINECONE_API_KEY` and `GROQ_API_KEY` in the service's **Environment** settings on Render. Never commit them. The Pinecone index must already be filled (run `store_index.py` locally once).

> Free Render services sleep after ~15 minutes without traffic, so the first request after that can take up to a minute.

---

## 🔌 API Endpoints

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/` | `GET` | Renders the chat interface. |
| `/get` | `POST` | RAG endpoint. Accepts JSON `{"msg": "query"}` or form data. Returns `{ "answer": "...", "standalone_question": "...", "response_time": 1.23 }`. |
| `/stream` | `POST` | Streaming RAG endpoint used by the web UI. Accepts JSON `{"msg": "query"}` and responds with Server-Sent Events: `token` `{text}` (repeated), then `done` `{answer, standalone_question, response_time}`; or `error` `{error}` (e.g. Groq rate limit). |

Both `/get` (JSON) and `/stream` accept an optional `history` list of recent messages, e.g. `{"msg": "uska ilaaj kya hai?", "history": [{"role": "user", "content": "What is asthma?"}, {"role": "assistant", "content": "Asthma is..."}]}`. The last 4 messages are used to rewrite a follow-up into a standalone question (returned as `standalone_question`) before searching the book. The web UI keeps chats in the browser's `localStorage`.
| `/api/status` | `GET` | Health check: status, active index and model. |

---

## 📋 Tech Stack

- **Framework**: Flask 3.x
- **LLM orchestration**: LangChain, LangChain-Groq, LangChain-Pinecone
- **LLM**: Groq
- **Embeddings**: `sentence-transformers/all-MiniLM-L6-v2` (384 dimensions)
- **Vector database**: Pinecone (serverless)
- **PDF extraction**: `pypdf`
- **Frontend**: HTML5, CSS3, vanilla JavaScript

---

## ⚠️ Medical Disclaimer

*This application is for educational, informational and research purposes only. It is not professional medical advice, diagnosis or treatment. Always consult a qualified physician or healthcare provider with any medical questions or emergencies.*

## 📄 License

Mozilla Public License 2.0 — see [LICENSE](LICENSE).

## 🙏 Acknowledgements

Based on PhysicianBot-Ai by Avani Solanki (MPL-2.0)
