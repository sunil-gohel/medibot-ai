# MediBot AI — Medical RAG Chatbot

An intelligent medical assistant web app built with **Flask**, **LangChain**, **HuggingFace Embeddings**, **Pinecone** and **Groq LLM**. It uses **Retrieval-Augmented Generation (RAG)** to answer clinical questions grounded in medical textbook content, with transparent source citations.

## 🌟 Features

- **Document ingestion & chunking**: Splits medical textbooks (`.pdf`) into semantic chunks with LangChain's `PyPDFLoader` and `RecursiveCharacterTextSplitter`.
- **Dense vector embeddings**: 384-dimensional embeddings from `sentence-transformers/all-MiniLM-L6-v2` (HuggingFace Inference API, or local if `sentence-transformers` is installed).
- **Pinecone vector store**: Serverless Pinecone index (`medical-chatbot`) for low-latency cosine similarity search.
- **Groq LLM reasoning**: Fast clinical responses via Groq's inference engine.
- **Grounded answers**: Responses stick to retrieved context, with automatic medical safety disclaimers.
- **Source citations**: Shows referenced pages and book excerpts for verification.
- **Follow-up questions**: Understands follow-ups such as "uska ilaaj kya hai?" using the last few messages.
- **Modern web UI**: Dark-mode interface with streaming answers, saved recent chats, and starter question chips.

---

## 🏛️ Architecture

```
[ dataset/Medical_book.pdf ]
            │
            ▼ (LangChain PyPDFLoader)
    [ Document Chunks ]
            │
            ▼ (sentence-transformers/all-MiniLM-L6-v2)
   [ 384-dim Dense Vectors ]
            │
            ▼ (store_index.py)
   [ Pinecone Vector Store ] (Index: medical-chatbot)
            │
            ▲ (Cosine Similarity Search)
            │
[ User Query via Flask UI ] ──► [ LangChain Retrieval Chain ] ──► [ Groq LLM ] ──► [ Answer + Citations ]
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
├── requirements.txt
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
HUGGINGFACEHUB_API_TOKEN="your-huggingface-token"
```
- Pinecone: [app.pinecone.io](https://app.pinecone.io)
- Groq: [console.groq.com](https://console.groq.com)
- HuggingFace: [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens) (needed unless you install `sentence-transformers` for local embeddings)

### 4. (Optional) Local embeddings — no HuggingFace token needed
To generate embeddings on your own machine instead of the HuggingFace Inference API (free, no API credits), install `sentence-transformers`:
```bash
pip install sentence-transformers
# or install everything at once:
pip install -r requirements-local.txt
```
When `sentence-transformers` is installed, the app uses local embeddings automatically and `HUGGINGFACEHUB_API_TOKEN` is not required. Note that it pulls in PyTorch (~1 GB), so skip it on small servers such as Render's 512 MB free tier.

To force the HuggingFace Inference API even when `sentence-transformers` is installed, add this to `.env`:
```env
EMBEDDINGS_MODE=api
```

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

### Step 2: Start the Flask app
```bash
python app.py
```

### Step 3: Open the chatbot
Go to `http://127.0.0.1:5003` (or the port set in the `PORT` environment variable).

---

## 🔌 API Endpoints

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/` | `GET` | Renders the chat interface. |
| `/get` | `POST` | RAG endpoint. Accepts JSON `{"msg": "query"}` or form data. Returns `{ "answer": "...", "sources": [...] }`. |
| `/stream` | `POST` | Streaming RAG endpoint used by the web UI. Accepts JSON `{"msg": "query"}` and responds with Server-Sent Events: `token` `{text}` (repeated), then `sources` `{sources}`, then `done` `{answer, response_time}`; or `error` `{error}` (e.g. Groq rate limit). |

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
