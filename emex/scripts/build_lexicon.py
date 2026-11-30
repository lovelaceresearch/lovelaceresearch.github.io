#!/usr/bin/env python3
"""Embed a large English word list once, with the very model the page runs (onnx-community/embeddinggemma-2-ONNX, q4),
so a single-word axis search needs no model in the browser: build_mine.py projects these vectors onto each space's
PCA axes and ships them as web/public/emex/lexicon.bin (about 1 byte per number).

    pip install onnxruntime tokenizers huggingface_hub numpy
    python3 emex/scripts/build_lexicon.py          # ~175 MB model download the first time, then a few minutes on a CPU

Writes emex/lexicon.npz (terms + 768-d unit vectors, float16; not in git, it is large and can always be made again).
The words: Gemma's own whole-word tokens that are English (in the system word list, or an inflection of a word in it),
plus everything in scripts/vocab.txt. The query is formatted exactly as the page does: "task: search result | query: <word>".
"""
import re, sys, time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from tokenizers import Tokenizer

EMEX = Path(__file__).resolve().parents[1]
REPO = 'onnx-community/embeddinggemma-2-ONNX'
PROMPT = 'task: search result | query: '
SHORT = {'ai', 'ar', 'vr', 'xr', 'ux', 'ui', 'tv', 'id', 'go', 'me', 'we', 'us', 'up', 'ok', 'os', 'pc', 'dj', 'lab', '3d', '2d'}

tok = Tokenizer.from_file(hf_hub_download(REPO, 'tokenizer.json'))
model = hf_hub_download(REPO, 'onnx/model_q4.onnx'); hf_hub_download(REPO, 'onnx/model_q4.onnx_data')

dict_words = {l.strip().lower() for l in open('/usr/share/dict/words')} if Path('/usr/share/dict/words').exists() else set()
def english(w):
    if w in SHORT or w in dict_words: return True
    for suf, rep in (('ies', 'y'), ('es', ''), ('s', ''), ('ed', ''), ('ed', 'e'), ('ing', ''), ('ing', 'e'), ('ly', ''), ('er', ''), ('ers', ''), ('ness', ''), ('ment', ''), ('al', ''), ('ity', ''), ('ive', 'e'), ('ism', ''), ('ist', '')):
        if w.endswith(suf) and len(w) - len(suf) >= 3 and w[:-len(suf)] + rep in dict_words: return True
    return False

pieces = sorted((i, t[1:]) for t, i in tok.get_vocab().items() if t.startswith('▁') and re.fullmatch(r'[a-z0-9]{2,24}', t[1:]))
terms = [w for _, w in pieces if (len(w) >= 3 or w in SHORT) and not w.isdigit() and english(w)]
own = [l.strip() for l in open(EMEX / 'scripts/vocab.txt') if l.strip()]
terms = list(dict.fromkeys([t.lower() for t in own] + terms))
print(len(terms), 'terms', file=sys.stderr)

sess = ort.InferenceSession(model, providers=['CPUExecutionProvider'])
empty = np.zeros((0, 512), np.float32)
E = np.zeros((len(terms), 768), np.float32)
B, t0 = 64, time.time()
order = sorted(range(len(terms)), key=lambda i: len(terms[i]))   # similar lengths together: little padding
for s in range(0, len(order), B):
    idx = order[s:s + B]
    enc = tok.encode_batch([PROMPT + terms[i] for i in idx])
    L = max(len(e.ids) for e in enc)
    ids = np.zeros((len(idx), L), np.int64); mask = np.zeros((len(idx), L), np.int64)
    for r, e in enumerate(enc): ids[r, :len(e.ids)] = e.ids; mask[r, :len(e.ids)] = 1   # right padding, as transformers.js
    out = sess.run(['sentence_embedding'], {'input_ids': ids, 'attention_mask': mask, 'image_features': empty, 'video_features': empty, 'audio_features': empty})[0]
    E[idx] = out / np.linalg.norm(out, axis=1, keepdims=True)
    if s // B % 20 == 0: print(f'{s + len(idx)}/{len(terms)}  {time.time() - t0:.0f}s', file=sys.stderr)
np.savez_compressed(EMEX / 'lexicon.npz', terms=np.array(terms), emb=E.astype(np.float16))
print(len(terms), 'words ->', EMEX / 'lexicon.npz')
