import os
import sys
import importlib.util
from langchain_core.embeddings import Embeddings
from langchain_community.document_loaders import PyPDFLoader, DirectoryLoader
try:
    from langchain_text_splitters import RecursiveCharacterTextSplitter
except ImportError:
    from langchain.text_splitter import RecursiveCharacterTextSplitter

from src.logger import logger
from src.exception import MedicalBotException


def load_pdf_file(data_path: str):
    """
    Extracts text from PDF documents in the given directory or file path.
    """
    logger.info(f"Starting PDF document loading from: {data_path}")
    try:
        if not os.path.exists(data_path):
            raise FileNotFoundError(f"Provided path does not exist: {data_path}")

        if os.path.isfile(data_path):
            logger.info(f"Loading single PDF file: {data_path}")
            loader = PyPDFLoader(data_path)
            documents = loader.load()
        else:
            logger.info(f"Loading PDF documents from directory: {data_path}")
            loader = DirectoryLoader(
                data_path,
                glob="*.pdf",
                loader_cls=PyPDFLoader
            )
            documents = loader.load()

        logger.info(f"Successfully loaded {len(documents)} document pages from {data_path}")
        return documents
    except Exception as e:
        logger.error(f"Failed to load PDF file from {data_path}")
        raise MedicalBotException(e, sys)


def text_split(extracted_data, chunk_size: int = 500, chunk_overlap: int = 50):
    """
    Splits loaded documents into smaller overlapping text chunks.
    """
    logger.info(f"Splitting {len(extracted_data)} documents (chunk_size={chunk_size}, chunk_overlap={chunk_overlap})...")
    try:
        text_splitter = RecursiveCharacterTextSplitter(
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap
        )
        text_chunks = text_splitter.split_documents(extracted_data)
        logger.info(f"Document splitting completed: Created {len(text_chunks)} text chunks.")
        return text_chunks
    except Exception as e:
        logger.error("Error occurred during document splitting.")
        raise MedicalBotException(e, sys)


PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FASTEMBED_CACHE_DIR = os.getenv("FASTEMBED_CACHE_DIR", os.path.join(PROJECT_ROOT, ".fastembed_cache"))


class FastEmbedEmbeddings(Embeddings):
    """
    LangChain embeddings backed by fastembed (ONNX Runtime, no PyTorch).
    Gives the same vectors as sentence-transformers for all-MiniLM-L6-v2 at a fraction of the memory.
    """

    def __init__(self, model_name: str, cache_dir: str = FASTEMBED_CACHE_DIR, threads: int = None):
        from fastembed import TextEmbedding
        self.model = TextEmbedding(model_name=model_name, cache_dir=cache_dir, threads=threads)

    def embed_documents(self, texts):
        return [vector.tolist() for vector in self.model.embed(list(texts), batch_size=64)]

    def embed_query(self, text):
        return next(iter(self.model.embed([text]))).tolist()


def download_hugging_face_embeddings(model_name: str = "sentence-transformers/all-MiniLM-L6-v2"):
    """
    Initializes 384-dimensional embeddings for sentence-transformers/all-MiniLM-L6-v2.

    Order (override with EMBEDDINGS_MODE=fastembed|local|api):
      1. fastembed (default, in requirements.txt): ONNX Runtime, low memory, fits Render's 512 MB free tier.
      2. sentence-transformers (optional, requirements-local.txt): PyTorch, ~1 GB.
      3. Hugging Face Inference API: needs HUGGINGFACEHUB_API_TOKEN and API credits.
    All three produce matching vectors, so the existing Pinecone index works with any of them.
    """
    mode = os.getenv("EMBEDDINGS_MODE", "").strip().lower()
    hf_token = os.getenv("HUGGINGFACEHUB_API_TOKEN") or os.getenv("HF_TOKEN")
    has = lambda module: importlib.util.find_spec(module) is not None

    if mode in ("", "fastembed") and has("fastembed"):
        logger.info(f"Loading fastembed (ONNX) embeddings for '{model_name}' from cache '{FASTEMBED_CACHE_DIR}'...")
        try:
            threads = int(os.getenv("EMBED_THREADS", "0")) or None
            embeddings = FastEmbedEmbeddings(model_name, threads=threads)
            logger.info("fastembed embeddings ready.")
            return embeddings
        except Exception as e:
            logger.error(f"Failed to load fastembed model '{model_name}': {str(e)}")
            raise MedicalBotException(e, sys)

    if mode in ("", "local") and has("sentence_transformers"):
        logger.info(f"Loading local sentence-transformers embeddings for '{model_name}'...")
        try:
            from langchain_huggingface import HuggingFaceEmbeddings
            embeddings = HuggingFaceEmbeddings(model_name=model_name, model_kwargs={"device": "cpu"})
            logger.info(f"Local embedding model '{model_name}' successfully loaded.")
            return embeddings
        except Exception as e:
            logger.error(f"Failed to load local embedding model '{model_name}': {str(e)}")
            raise MedicalBotException(e, sys)

    if mode in ("", "api") and hf_token:
        logger.info(f"Using Hugging Face Inference API for '{model_name}'.")
        try:
            from langchain_huggingface import HuggingFaceEndpointEmbeddings
            embeddings = HuggingFaceEndpointEmbeddings(model=model_name, huggingfacehub_api_token=hf_token)
            logger.info("HuggingFace Endpoint embeddings initialized successfully.")
            return embeddings
        except Exception as e:
            logger.error(f"Failed to initialize Hugging Face Endpoint embeddings: {str(e)}")
            raise MedicalBotException(e, sys)

    err_msg = (
        f"No embedding backend available for EMBEDDINGS_MODE='{mode or 'auto'}'. "
        "Install fastembed (pip install -r requirements.txt), or sentence-transformers, "
        "or set HUGGINGFACEHUB_API_TOKEN to use the Hugging Face Inference API."
    )
    logger.error(err_msg)
    raise MedicalBotException(err_msg, sys)
