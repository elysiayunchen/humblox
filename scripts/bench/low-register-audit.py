#!/usr/bin/env python3
"""低音回归审计：拿 data/studio 里的真人录音，用 pyin 独立估音高，核对
Basic Pitch 的结果——尤其是 MIDI 52（E3）以下的低音有没有认对。

为什么要单独一个脚本：M1 曾长期卡在「低音识别不了」（D-009），2026-12-06
用这个脚本核完才发现，问题不在模型音域，而在两处工程细节（D-016）：空录
起手的低频冲击被当成 A#0；低音真旋律的力度只有 0.34~0.49，被 0.5 的
力度门槛当成鬼音删掉。

用法：
    pip install librosa soundfile        # ffmpeg 需在 PATH 里
    python scripts/bench/low-register-audit.py
    python scripts/bench/low-register-audit.py --data data/studio --limit 20

输出：按 SNR 分组的一致率、MIDI 22 幻影音条数、低音偏差明细（--verbose）。

注意：data/studio 已经被 .gitignore 忽略，录音只在本机当夹具，不进仓库。
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import subprocess
import sys
import tempfile

import numpy as np

SR = 22050
HOP = 256
PHANTOM_MIDI = 22  # 空录起手爆音被 Basic Pitch 当成的最低音
LOW_MIDI = 52      # E3，低音区的上界
REF_MIDI = 60      # 对照组的下界


def decode(webm: str, wav: str) -> str:
    if os.path.exists(wav) and os.path.getmtime(wav) >= os.path.getmtime(webm):
        return wav
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", webm, "-ac", "1", "-ar", str(SR), wav],
        check=True,
    )
    return wav


def load(name: str, data_dir: str, wav_dir: str):
    import librosa

    meta = json.load(open(os.path.join(data_dir, name + ".json"), encoding="utf-8"))
    wav = decode(os.path.join(data_dir, name + ".webm"), os.path.join(wav_dir, name + ".wav"))
    y, _ = librosa.load(wav, sr=SR, mono=True)
    if len(y) < 2048:
        return None
    y = y / (np.max(np.abs(y)) + 1e-9)
    f0, voiced, prob = librosa.pyin(
        y, fmin=55.0, fmax=1046.0, sr=SR, frame_length=2048, hop_length=HOP
    )
    times = np.arange(len(f0)) * HOP / SR
    rows = []
    for note in meta.get("notes", []):
        idx = np.where((times >= note["startSeconds"]) & (times <= note["startSeconds"] + note["durSeconds"]))[0]
        if len(idx) == 0:
            continue
        sel = idx[voiced[idx] & ~np.isnan(f0[idx])]
        if len(sel) == 0:
            continue
        mid = float(np.median(librosa.hz_to_midi(f0[sel])))
        rows.append(
            {
                "midi": note["midi"],
                "amp": note["amplitude"],
                "dur": note["durSeconds"],
                "pyin": mid,
                "dev": abs(mid - note["midi"]),
                "prob": float(np.median(prob[sel])) if prob[sel] is not None else 0.0,
            }
        )
    noise = meta.get("noise") or {}
    return {
        "name": name,
        "duration": meta.get("durationSec", 0.0),
        "snr": noise.get("snrDb"),
        "denoised": noise.get("denoised"),
        "notes": rows,
        "raw": meta.get("notes", []),
    }


def pct(a: int, b: int) -> float:
    return a / b if b else 0.0


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.abspath(os.path.join(here, "..", ".."))
    ap = argparse.ArgumentParser(description="低音回归审计（pyin 对照 Basic Pitch）")
    ap.add_argument("--data", default=os.path.join(root, "data", "studio"), help="录音目录（webm + json）")
    ap.add_argument("--limit", type=int, default=0, help="只跑最近 N 条，0 表示全部")
    ap.add_argument("--verbose", action="store_true", help="打印每条低音音符的偏差")
    args = ap.parse_args()

    try:
        import librosa  # noqa: F401
    except ImportError:
        print("缺少 librosa：pip install librosa soundfile", file=sys.stderr)
        return 2

    names = sorted(
        (os.path.basename(p)[:-5] for p in glob.glob(os.path.join(args.data, "take-*.json"))),
        key=lambda n: int(n[5:]),
    )
    if args.limit:
        names = names[-args.limit:]

    wav_dir = tempfile.mkdtemp(prefix="humblox-audit-")
    results = []
    for i, name in enumerate(names, 1):
        try:
            r = load(name, args.data, wav_dir)
        except Exception as e:  # 单条坏文件不该中断整批
            print(f"跳过 {name}: {e}", file=sys.stderr)
            continue
        if r:
            results.append(r)
        if i % 20 == 0:
            print(f"... {i}/{len(names)}", file=sys.stderr)

    phantom = [r for r in results if len(r["raw"]) == 1 and r["raw"][0]["midi"] == PHANTOM_MIDI]
    low = [x for r in results for x in r["notes"] if x["midi"] <= LOW_MIDI]
    ref = [x for r in results for x in r["notes"] if x["midi"] >= REF_MIDI]

    def agree(group):
        return sum(1 for x in group if x["dev"] <= 1.0)

    print(f"录音 {len(results)} 条，空录幻影 MIDI {PHANTOM_MIDI} {len(phantom)} 条")
    print(f"低音（MIDI ≤ {LOW_MIDI}）{len(low)} 个，pyin ±1 半音一致率 {pct(agree(low), len(low)):.1%}")
    print(f"对照（MIDI ≥ {REF_MIDI}）{len(ref)} 个，一致率 {pct(agree(ref), len(ref)):.1%}")

    for label, keep in (
        ("SNR ≥ 25", lambda r: (r["snr"] or 0) >= 25),
        ("8 ≤ SNR < 25", lambda r: 8 <= (r["snr"] or 0) < 25),
        ("SNR < 8", lambda r: (r["snr"] or 0) < 8),
    ):
        sub = [x for r in results if keep(r) for x in r["notes"] if x["midi"] <= LOW_MIDI]
        if sub:
            print(f"  {label}: {len(sub)} 个低音，一致率 {pct(agree(sub), len(sub)):.1%}")

    if args.verbose:
        print("\n低音偏差明细：")
        for r in results:
            low_rows = [x for x in r["notes"] if x["midi"] <= LOW_MIDI]
            for x in low_rows:
                print(
                    f"  {r['name']} SNR {(r['snr'] or 0):5.1f} "
                    f"BP {x['midi']:3d} pyin {x['pyin']:5.1f} 偏差 {x['dev']:4.1f} "
                    f"力度 {x['amp']:.2f} 时长 {x['dur']:.2f}s pyin置信 {x['prob']:.2f}"
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
