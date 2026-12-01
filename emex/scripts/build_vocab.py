#!/usr/bin/env python3
"""The words the search box lists and the examples it shows (mine/vocab.txt, in the order they are listed), embedded with the
very model the page runs (onnx-community/embeddinggemma-2-ONNX, q4) as a search query -> mine/vocab.npz.

    pip install onnxruntime tokenizers huggingface_hub numpy
    python3 emex/scripts/build_vocab.py && python3 emex/scripts/build_mine.py      # after changing the words

Downloads the model (~175 MB) the first time only; build_lexicon.py uses the same files.
"""
from pathlib import Path

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from tokenizers import Tokenizer

EMEX = Path(__file__).resolve().parents[1]
REPO = 'onnx-community/embeddinggemma-2-ONNX'
PROMPT = 'task: search result | query: '   # as the page formats a typed word

terms = list(dict.fromkeys(l.strip() for l in (EMEX / 'mine/vocab.txt').read_text().splitlines() if l.strip()))
tok = Tokenizer.from_file(hf_hub_download(REPO, 'tokenizer.json'))
model = hf_hub_download(REPO, 'onnx/model_q4.onnx'); hf_hub_download(REPO, 'onnx/model_q4.onnx_data')
sess = ort.InferenceSession(model, providers=['CPUExecutionProvider'])
empty = np.zeros((0, 512), np.float32)
E = []
for t in terms:
    ids = np.array([tok.encode(PROMPT + t).ids], np.int64)
    v = sess.run(['sentence_embedding'], {'input_ids': ids, 'attention_mask': np.ones_like(ids), 'image_features': empty,
                                          'video_features': empty, 'audio_features': empty})[0][0]
    E.append(v / np.linalg.norm(v))
np.savez(EMEX / 'mine/vocab.npz', terms=np.array(terms), emb=np.array(E, np.float32))
print(len(terms), 'words ->', EMEX / 'mine/vocab.npz')
