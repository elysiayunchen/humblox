"""看一眼导出的 MIDI 里到底装了什么。不依赖任何库。"""
import sys

data = open(sys.argv[1], 'rb').read()

def vlq(buf, i):
    value = 0
    while True:
        b = buf[i]
        i += 1
        value = value * 128 + (b & 0x7F)
        if not (b & 0x80):
            break
    return value, i

assert data[0:4] == b'MThd', '不是 MIDI 文件'
header_len = int.from_bytes(data[4:8], 'big')
fmt = int.from_bytes(data[8:10], 'big')
ntrks = int.from_bytes(data[10:12], 'big')
ppq = int.from_bytes(data[12:14], 'big')
print(f'format={fmt}  tracks={ntrks}  ppq={ppq}')

offset = 8 + header_len
bpm = 120
total_notes = 0

for t in range(ntrks):
    assert data[offset:offset + 4] == b'MTrk', f'第 {t} 条轨不是 MTrk'
    length = int.from_bytes(data[offset + 4:offset + 8], 'big')
    end = offset + 8 + length
    cursor = offset + 8
    tick = 0
    running = 0
    name = ''
    program = None
    notes = []
    open_notes = {}

    while cursor < end:
        delta, cursor = vlq(data, cursor)
        tick += delta
        status = data[cursor]

        if status < 0x80:
            status = running
        else:
            cursor += 1
            if status < 0xF0:
                running = status

        if status == 0xFF:
            meta = data[cursor]
            mlen = data[cursor + 1]
            payload = data[cursor + 2:cursor + 2 + mlen]
            if meta == 0x03:
                name = payload.decode('utf-8', 'replace')
            if meta == 0x51 and mlen == 3:
                micros = int.from_bytes(payload, 'big')
                bpm = round(60_000_000 / micros)
            cursor += 2 + mlen
            if meta == 0x2F:
                break
            continue

        kind = status & 0xF0
        channel = status & 0x0F
        if kind == 0xC0:
            program = data[cursor]
            cursor += 1
            continue

        pitch = data[cursor]
        velocity = data[cursor + 1]
        cursor += 2
        key = (channel, pitch)
        if kind == 0x90 and velocity > 0:
            open_notes[key] = (tick, velocity)
        elif kind == 0x80 or (kind == 0x90 and velocity == 0):
            if key in open_notes:
                start_tick, vel = open_notes.pop(key)
                notes.append((start_tick, tick - start_tick, pitch, vel))

    notes.sort()
    total_notes += len(notes)
    seconds = ppq * bpm / 60
    head = f'轨 {t}: 名字="{name}" 程序={program} 音符={len(notes)}'
    if notes:
        first = notes[0]
        head += f' 首音 {first[0] / seconds:.2f}s 长 {first[1] / seconds:.2f}s 音高 {first[2]}'
    print(head)
    offset = end

print(f'\n速度={bpm} BPM  总音符={total_notes}')
