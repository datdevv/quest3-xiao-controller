#!/usr/bin/env python3
"""1-command Meta Quest 1 / 2 / 3 Touch Plus controller pairer & mode manager for XIAO nRF52840.

Usage:
  python3 tools/pair.py              Pair 1 controller (Quest 3: hold Menu+Y or Meta+B for 4s)
  python3 tools/pair.py --both       Pair Left + Right controllers back-to-back into the same network
  python3 tools/pair.py --status     Show connected controllers, battery %, and link health
  python3 tools/pair.py --mode ds4   Switch USB mode (ds4 | hid | xinput)
"""
import argparse
import json
import os
import struct
import sys
import time

TOOLS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, TOOLS)
sys.path.insert(0, os.path.join(TOOLS, "vendor"))

from bridge import Bridge
import dm


def pair_one(b, p):
    print("\nHold Menu + Y (Left) or Meta + B (Right) on your Quest 3 controller for ~4s until its LED blinks...")
    id0, id1 = dm.connect(b)
    dm.info(b)
    rec = struct.pack("<I", p["network_id"]) + bytes.fromhex(p["link_key"])
    method = dm.write_pairing_record(b, rec)
    p["controllers"][f"{id0:08x}{id1:08x}"] = {"paired_at": time.strftime("%Y-%m-%d %H:%M:%S")}
    json.dump(p, open(dm.PAIRING_FILE, "w"), indent=2)
    print(f"Paired via {method} -> network {p['network_id']:#010x}")
    try:
        b.dm_cmd(dm.RESET)
    except (TimeoutError, RuntimeError):
        pass
    ok = b.pair_store(p["network_id"], bytes.fromhex(p["link_key"]))
    print("Saved pairing in XIAO flash:", "OK" if ok else "FAILED")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--both", action="store_true", help="Pair two controllers (Left + Right) sequentially")
    ap.add_argument("--status", action="store_true", help="Print dongle status & connected controllers")
    ap.add_argument("--mode", choices=["hid", "ds4", "xinput"], help="Switch USB gamepad mode")
    args = ap.parse_args()

    b = Bridge()
    print("Dongle:", b.ping()[1])

    if args.status:
        print("Status:", b.status())
        print("Link:  ", b.link_stats())
        b.s.close()
        return

    if args.mode:
        mode_idx = {"hid": 0, "ds4": 1, "xinput": 2}[args.mode]
        s = b.settings_get()
        s["mode"] = mode_idx
        b.settings_set(s, persist=True)
        b.s.flush()
        time.sleep(0.4)
        b.s.close()
        print(f"Switched to {args.mode.upper()} mode (board rebooting).")
        return

    p = dm.load_or_create_pairing()
    count = 2 if args.both else 1
    for i in range(count):
        if count == 2:
            print(f"\n=== Controller {i + 1} / 2 ===")
        pair_one(b, p)
        if i + 1 < count:
            time.sleep(1.0)

    b.link_resume()
    time.sleep(0.5)
    print("\nActive status:", b.status())
    b.s.close()


if __name__ == "__main__":
    main()
