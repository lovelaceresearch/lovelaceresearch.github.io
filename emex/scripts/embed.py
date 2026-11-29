import json, glob, os, numpy as np, torch, pickle
from PIL import Image
from sentence_transformers import SentenceTransformer
torch.set_num_threads(4)
P = json.load(open('projects.json'))
m = SentenceTransformer('google/embeddinggemma-2', model_kwargs={"torch_dtype": torch.float32}, config_kwargs={"audio_config": None})
CF = 'raw/cache.pkl'; cache = pickle.load(open(CF, 'rb')) if os.path.exists(CF) else {}
def save(): pickle.dump(cache, open(CF, 'wb'))
def load(f):
    im = Image.open(f).convert('RGB'); im.thumbnail((768, 768)); return im
for p in P:
    p['image_files'] = sorted(f for f in glob.glob(f"raw/img/{p['slug']}__*") if not f.endswith('.mp4'))
json.dump(P, open('projects.json', 'w'), indent=1, ensure_ascii=False)
text = {p['slug']: f"title: {p['title']} | text: {p['description']}" for p in P}
for n, p in enumerate(P):                       # stage 1: text
    k = ('t', p['slug'])
    if k not in cache: cache[k] = m.encode([text[p['slug']]], normalize_embeddings=True)[0]; save()
print('text done', flush=True)
allf = [f for p in P for f in p['image_files']]
for n, f in enumerate(allf):                    # stage 2: every image
    k = ('i', f)
    if k not in cache: cache[k] = m.encode([load(f)], normalize_embeddings=True)[0]; save()
    if n % 10 == 0: print('img', n, '/', len(allf), flush=True)
for n, p in enumerate(P):                       # stage 3: interleaved text + first 2 images
    k = ('c', p['slug'])
    ims = [load(f) for f in p['image_files'][:2]]
    if k not in cache:
        cache[k] = m.encode([{"text": text[p['slug']] + " " + " ".join(["<|image|>"] * len(ims)), "image": ims}], normalize_embeddings=True)[0]; save()
    print('comb', n, flush=True)
T = np.array([cache[('t', p['slug'])] for p in P])
I = []
for p in P:
    v = np.mean([cache[('i', f)] for f in p['image_files']], 0); I.append(v / np.linalg.norm(v))
C = np.array([cache[('c', p['slug'])] for p in P])
np.savez('embeddings.npz', text=T, image=np.array(I), combined=C, slugs=np.array([p['slug'] for p in P]))
print('ALL DONE', flush=True)
