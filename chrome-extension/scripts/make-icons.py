"""Draws the extension icon (rounded square + up/down arrows) as PNGs, no dependencies."""
import struct, zlib, sys

def png(path, size, px):
    raw = b''.join(b'\x00' + bytes(sum((px[y*size+x] for x in range(size)), ())) for y in range(size))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

def inside(u, v):
    """u,v in [0,1]. Returns 0 transparent, 1 background, 2 white glyph."""
    r = 0.22
    cx, cy = min(max(u, r), 1 - r), min(max(v, r), 1 - r)
    if (u - cx) ** 2 + (v - cy) ** 2 > r * r: return 0
    # up arrow (left) and down arrow (right)
    def arrow(x0, up):
        tri_y0, tri_y1 = (0.22, 0.46) if up else (0.78, 0.54)
        t = (v - tri_y0) / (tri_y1 - tri_y0)
        if 0 <= t <= 1 and abs(u - x0) <= 0.15 * t: return True
        sy0, sy1 = (0.44, 0.80) if up else (0.20, 0.56)
        return sy0 <= v <= sy1 and abs(u - x0) <= 0.055
    if arrow(0.34, True) or arrow(0.66, False): return 2
    return 1

BG, FG = (230, 33, 23), (255, 255, 255)
for size in (16, 32, 48, 96, 128):
    ss, px = 4, []
    for y in range(size):
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    k = inside((x + (sx + .5) / ss) / size, (y + (sy + .5) / ss) / size)
                    if k:
                        c = BG if k == 1 else FG
                        acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; acc[3] += 1
            n = acc[3]
            px.append((acc[0] // n, acc[1] // n, acc[2] // n, 255 * n // (ss * ss)) if n else (0, 0, 0, 0))
    png(f'public/icon/{size}.png', size, px)
print('icons written')
