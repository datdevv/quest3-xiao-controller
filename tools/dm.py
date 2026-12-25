"""Talk to a controller in DM/pairing mode (hold HOME+Y or HOME+B first).

  dm.py info                 connect to the first advertising controller, print serial/versions/battery
  dm.py pair [--key HEX]     write the dongle's pairing record (network id + link key), then reset
"""
import argparse
import json
import os
import secrets
import struct
import time

from bridge import Bridge

PAIRING_FILE = os.path.join(os.path.dirname(__file__), "pairing.json")

GET_SN, GET_APP_VER, GET_SPL_VER, GET_BATTERY, IS_UNLOCKED = 0x03, 0x24, 0x25, 0x2F, 0x3D
PAIRING_DATA_ENC, SETUP_X25519_KEYS = 0x11, 0x12
SET_PAIRING, RESET = 0x14, 0x15


# Pure-Python X25519 (RFC 7748) & AES-128-CCM (RFC 3610) for Quest 2 / Quest 3 Touch Plus pairing.
_P25519 = (1 << 255) - 19
_SBOX = (
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
)
_RCON = (0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36)


def _x25519(k_bytes, u_bytes):
    k = bytearray(k_bytes)
    k[0] &= 248
    k[31] = (k[31] & 127) | 64
    kv = int.from_bytes(k, "little")
    u = int.from_bytes(u_bytes, "little") & ((1 << 255) - 1)
    x_1, x_2, z_2, x_3, z_3, swap = u, 1, 0, u, 1, 0
    for t in range(254, -1, -1):
        kt = (kv >> t) & 1
        swap ^= kt
        if swap:
            x_2, x_3 = x_3, x_2
            z_2, z_3 = z_3, z_2
        swap = kt
        a = (x_2 + z_2) % _P25519
        aa = (a * a) % _P25519
        b = (x_2 - z_2) % _P25519
        bb = (b * b) % _P25519
        e = (aa - bb) % _P25519
        c = (x_3 + z_3) % _P25519
        d = (x_3 - z_3) % _P25519
        da = (d * a) % _P25519
        cb = (c * b) % _P25519
        x_3 = pow(da + cb, 2, _P25519)
        z_3 = (x_1 * pow(da - cb, 2, _P25519)) % _P25519
        x_2 = (aa * bb) % _P25519
        z_2 = (e * (aa + 121665 * e)) % _P25519
    if swap:
        x_2, x_3 = x_3, x_2
        z_2, z_3 = z_3, z_2
    return ((x_2 * pow(z_2, _P25519 - 2, _P25519)) % _P25519).to_bytes(32, "little")


def _aes_ccm_encrypt(key, nonce, plaintext, aad=b"\x00", tag_len=4):
    rk = list(key)
    for r in range(1, 11):
        t = rk[-4:]
        t = [_SBOX[t[1]] ^ _RCON[r], _SBOX[t[2]], _SBOX[t[3]], _SBOX[t[0]]]
        for i in range(4):
            rk.append(rk[-16] ^ t[i])
        for _ in range(12):
            rk.append(rk[-16] ^ rk[-4])
    rks = [bytes(rk[i : i + 16]) for i in range(0, 176, 16)]

    def enc(blk):
        s = bytearray(a ^ b for a, b in zip(blk, rks[0]))
        for r in range(1, 11):
            for i in range(16):
                s[i] = _SBOX[s[i]]
            s[1], s[5], s[9], s[13] = s[5], s[9], s[13], s[1]
            s[2], s[6], s[10], s[14] = s[10], s[14], s[2], s[6]
            s[3], s[7], s[11], s[15] = s[15], s[3], s[7], s[11]
            if r < 10:
                for c in range(0, 16, 4):
                    a0, a1, a2, a3 = s[c], s[c + 1], s[c + 2], s[c + 3]
                    tt = a0 ^ a1 ^ a2 ^ a3
                    xt = lambda v: ((v << 1) ^ 0x1B) & 0xFF if (v & 0x80) else (v << 1)
                    s[c] ^= tt ^ xt(a0 ^ a1)
                    s[c + 1] ^= tt ^ xt(a1 ^ a2)
                    s[c + 2] ^= tt ^ xt(a2 ^ a3)
                    s[c + 3] ^= tt ^ xt(a3 ^ a0)
            k = rks[r]
            for i in range(16):
                s[i] ^= k[i]
        return bytes(s)

    xor = lambda a, b: bytes(x ^ y for x, y in zip(a, b))
    L = 15 - len(nonce)
    flags = (1 << 6 if aad else 0) | (((tag_len - 2) // 2) << 3) | (L - 1)
    x = enc(bytes([flags]) + nonce + len(plaintext).to_bytes(L, "big"))
    if aad:
        ae = len(aad).to_bytes(2, "big") + aad
        if len(ae) % 16:
            ae += b"\x00" * (16 - len(ae) % 16)
        for i in range(0, len(ae), 16):
            x = enc(xor(x, ae[i : i + 16]))
    pt = plaintext + (b"\x00" * (16 - len(plaintext) % 16) if len(plaintext) % 16 else b"")
    for i in range(0, len(pt), 16):
        x = enc(xor(x, pt[i : i + 16]))
    s0 = enc(bytes([L - 1]) + nonce + (0).to_bytes(L, "big"))
    tag = xor(x[:tag_len], s0[:tag_len])
    ct = bytearray()
    for idx, i in enumerate(range(0, len(plaintext), 16), start=1):
        si = enc(bytes([L - 1]) + nonce + idx.to_bytes(L, "big"))
        chunk = plaintext[i : i + 16]
        ct += xor(chunk, si[: len(chunk)])
    return bytes(ct) + tag


def write_pairing_record(b, rec):
    """Write 20-byte pairing record via plaintext 0x14 (Quest 1) or X25519+AES-CCM 0x12/0x11 (Quest 2/3)."""
    err, _ = b.dm_cmd(SET_PAIRING, rec)
    if not err:
        return "plaintext (0x14)"
    priv = secrets.token_bytes(32)
    pub = _x25519(priv, bytes([9]) + bytes(31))
    err12, resp12 = b.dm_cmd(SETUP_X25519_KEYS, pub, read=True)
    if err12 or len(resp12) < 32:
        raise SystemExit(f"controller rejected plaintext pairing (0x14) and X25519 key exchange (0x12 err={err12})")
    shared = _x25519(priv, resp12[:32])
    iv = secrets.token_bytes(8)
    ct = _aes_ccm_encrypt(shared[:16], b"\x00" * 5 + iv, rec, aad=b"\x00", tag_len=4)
    err11, _ = b.dm_cmd(PAIRING_DATA_ENC, iv + ct, read=False)
    if err11:
        raise SystemExit("controller rejected encrypted PairingData (0x11)")
    return "X25519 + AES-CCM (0x12/0x11)"


def good_network_id():
    """Random 32-bit radio address with no long runs of identical bits (Nordic guidance)."""
    while True:
        v = secrets.randbits(32)
        bits = f"{v:032b}"
        transitions = sum(bits[i] != bits[i + 1] for i in range(31))
        if transitions >= 10 and "000000" not in bits and "111111" not in bits and v not in (0xFACEB00C,):
            return v


def load_or_create_pairing():
    if os.path.exists(PAIRING_FILE):
        return json.load(open(PAIRING_FILE))
    p = {"network_id": good_network_id(), "link_key": secrets.token_hex(16), "controllers": {}}
    json.dump(p, open(PAIRING_FILE, "w"), indent=2)
    return p


def connect(b):
    b.dm_start(any_device=True)
    print("waiting for a controller in pairing mode (HOME+Y / HOME+B)...")
    connected, id0, id1 = b.dm_wait_link(timeout=90)
    print(f"connected: id0={id0:#010x} id1={id1:#010x}")
    time.sleep(0.05)
    return id0, id1


def info(b):
    err, sn = b.dm_cmd(GET_SN, read=True)
    print("serial:     ", sn.rstrip(b"\0").decode(errors="replace"), "(err)" if err else "")
    for name, cmd in [("app version", GET_APP_VER), ("spl version", GET_SPL_VER)]:
        err, v = b.dm_cmd(cmd, read=True)
        print(f"{name}: ", "err" if err else f"{v[0]}.{v[1]}.{v[2]}.{v[3]} {v[4:].rstrip(bytes(1)).decode(errors='replace')}  raw={v.hex()}")
    err, v = b.dm_cmd(GET_BATTERY, read=True)
    print("battery:    ", v.hex(), "(err)" if err else "")
    err, v = b.dm_cmd(IS_UNLOCKED, read=True)
    print("unlocked:   ", v.hex(), "(err)" if err else "")
    print("link stats: ", b.dm_stats())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=["info", "pair"])
    args = ap.parse_args()
    b = Bridge()
    print("dongle:", b.ping())
    id0, id1 = connect(b)
    info(b)
    if args.action == "pair":
        p = load_or_create_pairing()
        rec = struct.pack("<I", p["network_id"]) + bytes.fromhex(p["link_key"])
        method = write_pairing_record(b, rec)
        p["controllers"][f"{id0:08x}{id1:08x}"] = {"paired_at": time.strftime("%Y-%m-%d %H:%M:%S")}
        json.dump(p, open(PAIRING_FILE, "w"), indent=2)
        print(f"pairing written via {method}: network id {p['network_id']:#010x}")
        try:
            b.dm_cmd(RESET)
        except (TimeoutError, RuntimeError):
            pass  # the controller resets before/after acking
        print("controller reset into its main app")
        stored = b.pair_store(p["network_id"], bytes.fromhex(p["link_key"]))
        print("pairing saved to the dongle" if stored else "WARNING: saving the pairing to the dongle failed")
    b.link_resume()  # back to hosting the main link (if a pairing is stored)


if __name__ == "__main__":
    main()
