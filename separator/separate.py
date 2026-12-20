"""
separate.py - Mai Beat Lab "piano mode" helper.

Splits a recording into the singing voice and everything else (piano) with
Demucs (htdemucs), fully offline once the model has been downloaded by
"Setup Piano Mode.bat".

Usage
    python separate.py INPUT.wav OUTDIR      -> OUTDIR/vocals.wav + OUTDIR/accompaniment.wav
    python separate.py --warmup              -> downloads the model + runs a tiny self-test

The Electron app always sends a 44.1 kHz WAV (it decodes Telegram OGG/Opus,
MP3 etc. itself), so this script only ever reads WAV - no FFmpeg needed.

Progress is printed as one JSON line per update, prefixed with "@@BEATLAB ":
    @@BEATLAB {"type": "stage", "stage": "loading model"}
    @@BEATLAB {"type": "progress", "value": 0.42}
    @@BEATLAB {"type": "done", "vocals": "...", "accompaniment": "..."}
    @@BEATLAB {"type": "error", "message": "..."}
"""
import argparse
import json
import os
import sys
import tempfile
import types

MODEL_NAME = "htdemucs"


def emit(kind, **data):
    print("@@BEATLAB " + json.dumps({"type": kind, **data}), flush=True)


def load_model():
    import torch
    from demucs.pretrained import get_model

    emit("stage", stage="loading model")
    torch.set_num_threads(max(1, (os.cpu_count() or 2) - 1))
    model = get_model(MODEL_NAME)  # downloads once (~80 MB) into the torch cache
    model.eval()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    return model, device


def patch_progress():
    """demucs.apply uses tqdm for progress; replace it with JSON progress lines."""
    import demucs.apply as apply_mod

    def tqdm_json(iterable, **_kw):
        items = list(iterable)
        total = max(1, len(items))
        for i, item in enumerate(items):
            yield item
            emit("progress", value=round((i + 1) / total, 3))

    apply_mod.tqdm = types.SimpleNamespace(tqdm=tqdm_json)


def separate(model, device, in_path, out_dir):
    import numpy as np
    import soundfile as sf
    import torch
    from demucs.apply import apply_model

    emit("stage", stage="reading audio")
    data, sr = sf.read(in_path, dtype="float32", always_2d=True)  # (frames, channels)
    wav = torch.from_numpy(np.ascontiguousarray(data.T))           # (channels, frames)

    # Demucs expects stereo at the model rate
    if wav.shape[0] == 1:
        wav = wav.repeat(2, 1)
    elif wav.shape[0] > 2:
        wav = wav[:2]
    if sr != model.samplerate:
        import julius
        wav = julius.resample_frac(wav, sr, model.samplerate)
        sr = model.samplerate

    # Same normalisation as the official demucs CLI
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std()
    if float(std) < 1e-8:
        std = torch.tensor(1.0)
    wav = (wav - mean) / std

    emit("stage", stage="separating")
    patch_progress()
    with torch.no_grad():
        sources = apply_model(model, wav[None], device=device, shifts=1, split=True,
                              overlap=0.25, progress=True)[0]
    sources = sources * std + mean

    vocal_idx = model.sources.index("vocals")
    vocals = sources[vocal_idx]
    accompaniment = sources.sum(0) - vocals          # drums + bass + other = the piano part

    emit("stage", stage="writing")
    os.makedirs(out_dir, exist_ok=True)
    v_path = os.path.join(out_dir, "vocals.wav")
    a_path = os.path.join(out_dir, "accompaniment.wav")
    sf.write(v_path, vocals.clamp(-1, 1).T.cpu().numpy(), sr, subtype="PCM_16")
    sf.write(a_path, accompaniment.clamp(-1, 1).T.cpu().numpy(), sr, subtype="PCM_16")
    return v_path, a_path


def warmup():
    """Download the model and prove the whole chain works on 2 s of test audio."""
    import numpy as np
    import soundfile as sf

    model, device = load_model()
    sr = 44100
    t = np.arange(sr * 2) / sr
    test = (0.2 * np.sin(2 * np.pi * 220 * t) + 0.1 * np.sin(2 * np.pi * 330 * t)).astype("float32")
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "test.wav")
        sf.write(src, np.stack([test, test], axis=1), sr)
        v, a = separate(model, device, src, tmp)
        ok = os.path.getsize(v) > 1000 and os.path.getsize(a) > 1000
    emit("done", warmup=True, device=device, ok=ok)
    return 0 if ok else 1


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input", nargs="?")
    parser.add_argument("outdir", nargs="?")
    parser.add_argument("--warmup", action="store_true")
    args = parser.parse_args()
    try:
        if args.warmup:
            return warmup()
        if not args.input or not args.outdir:
            emit("error", message="usage: separate.py INPUT.wav OUTDIR")
            return 2
        model, device = load_model()
        v, a = separate(model, device, args.input, args.outdir)
        emit("done", vocals=v, accompaniment=a, device=device)
        return 0
    except Exception as exc:  # report every failure as one calm JSON line
        emit("error", message=f"{type(exc).__name__}: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
