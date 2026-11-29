import numpy as np, torch
from sentence_transformers import SentenceTransformer
m = SentenceTransformer('google/embeddinggemma-2', model_kwargs={"torch_dtype": torch.float32}, config_kwargs={"audio_config": None, "vision_config": None})
terms = [l.strip() for l in open('scripts/vocab.txt') if l.strip()]
terms = list(dict.fromkeys(terms))
E = m.encode(terms, prompt_name="SearchQuery", normalize_embeddings=True, batch_size=32)
np.savez('vocab.npz', terms=np.array(terms), emb=E)
print(len(terms), E.shape)
