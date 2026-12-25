#!/usr/bin/env python3
"""1-command flasher / recovery tool for Seeed Studio XIAO nRF52840 (Sense) -> QuestPad.

Works regardless of what firmware is currently on your XIAO:
  1. Already mounted as /Volumes/XIAO-SENSE (UF2 drive) -> copies questpad-xiao.uf2 directly.
  2. Already running QuestPad (HID or DS4 mode) -> sends CMD_DFU to enter XIAO-SENSE UF2 mode, then flashes.
  3. Running Arduino / CircuitPython / custom sketch (VID 0x2886) -> triggers 1200-baud Serial DFU
     and flashes questpad-xiao-dfu.zip via adafruit-nrfutil (auto-bootstrapped in .venv if needed).
"""
import argparse
import glob
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")
PREBUILT = os.path.join(ROOT, "firmware", "prebuilt")
UF2_FILE = os.path.join(PREBUILT, "questpad-xiao.uf2")
ZIP_FILE = os.path.join(PREBUILT, "questpad-xiao-dfu.zip")

sys.path.insert(0, TOOLS)
sys.path.insert(0, os.path.join(TOOLS, "vendor"))

import serial
import serial.tools.list_ports
from bridge import Bridge, DONGLE_IDS


def find_uf2_drive():
    mounts = glob.glob("/Volumes/*") if sys.platform == "darwin" else (
        glob.glob("/media/*/*") + glob.glob("/run/media/*/*") + glob.glob("/media/*")
    )
    for d in mounts:
        info = os.path.join(d, "INFO_UF2.TXT")
        if os.path.exists(info):
            try:
                txt = open(info).read()
                if "XIAO" in txt or "nRF52840" in txt:
                    return d
            except OSError:
                pass
    return None


def flash_uf2(drive):
    img = open(UF2_FILE, "rb").read()
    dst = os.path.join(drive, "QUESTPAD.UF2")
    print(f"[UF2] Copying {len(img)} bytes -> {dst}")
    try:
        with open(dst, "wb") as f:
            f.write(img)
            f.flush()
            os.fsync(f.fileno())
    except OSError:
        pass  # expected when the drive auto-ejects on reboot
    for _ in range(40):
        if not os.path.exists(os.path.join(drive, "INFO_UF2.TXT")):
            break
        time.sleep(0.25)
    print("[UF2] Flash complete, waiting for QuestPad reboot...")


def ensure_nrfutil():
    venv = os.path.join(ROOT, ".venv")
    exe = os.path.join(venv, "bin", "adafruit-nrfutil")
    if os.path.exists(exe):
        return exe
    print("[DFU] Bootstrapping local .venv with adafruit-nrfutil (one-time)...")
    subprocess.run([sys.executable, "-m", "venv", venv], check=True)
    subprocess.run([os.path.join(venv, "bin", "pip"), "install", "-q", "adafruit-nrfutil"], check=True)
    return exe


def find_xiao_port():
    for p in serial.tools.list_ports.comports():
        if p.vid == 0x2886:
            return p
    return None


def flash_serial_dfu(port_info):
    nrfutil = ensure_nrfutil()
    p = port_info
    if p.pid != 0x0045:
        print(f"[DFU] Triggering 1200-baud touch on {p.device}...")
        try:
            s = serial.Serial(p.device, 1200)
            s.dtr = False
            time.sleep(0.1)
            s.close()
        except OSError:
            pass
        for _ in range(30):
            time.sleep(0.25)
            p2 = find_xiao_port()
            if p2 and p2.pid == 0x0045:
                p = p2
                break
    time.sleep(0.5)
    print(f"[DFU] Flashing {os.path.basename(ZIP_FILE)} on {p.device}...")
    subprocess.run([
        nrfutil, "dfu", "serial",
        "--package", ZIP_FILE,
        "-p", p.device,
        "-b", "115200",
        "--singlebank",
    ], check=True)


def wait_questpad(set_ds4=True):
    for _ in range(35):
        time.sleep(0.35)
        try:
            b = Bridge()
            ver = b.ping()
            print(f"[OK] Board online: {ver[1]}")
            if set_ds4:
                s = b.settings_get()
                if s["mode"] != 1:
                    print("[OK] Switching to DS4 mode (native macOS/Steam/WebHID gyro)...")
                    s["mode"] = 1
                    b.settings_set(s, persist=True)
                    b.s.flush()
                    time.sleep(0.4)
                    b.s.close()
                    return wait_questpad(set_ds4=False)
            print("[OK] Status:", b.status())
            b.s.close()
            return True
        except BaseException:
            pass
    return False


def main():
    ap = argparse.ArgumentParser(description="Flash QuestPad firmware onto Seeed XIAO nRF52840 (Sense)")
    ap.add_argument("--hid", action="store_true", help="Keep generic HID mode instead of switching to DS4 mode")
    args = ap.parse_args()

    drive = find_uf2_drive()
    if drive:
        flash_uf2(drive)
        wait_questpad(set_ds4=not args.hid)
        return

    # Check if already running QuestPad
    for p in serial.tools.list_ports.comports():
        if (p.vid, p.pid) in DONGLE_IDS:
            print(f"[UF2] QuestPad already running on {p.device} — rebooting into XIAO-SENSE bootloader...")
            b = Bridge(p.device)
            b.send(b"\x7F")  # CMD_DFU -> GPREGRET = 0x57
            b.s.flush()
            time.sleep(0.2)
            b.s.close()
            for _ in range(40):
                time.sleep(0.25)
                drive = find_uf2_drive()
                if drive:
                    flash_uf2(drive)
                    wait_questpad(set_ds4=not args.hid)
                    return

    # Otherwise check for Seeed XIAO running Arduino / CircuitPython / stock firmware
    xiao = find_xiao_port()
    if xiao:
        flash_serial_dfu(xiao)
        wait_questpad(set_ds4=not args.hid)
        return

    print("No Seeed XIAO nRF52840 detected.")
    print("Plug it in via USB-C (data cable), or double-click the tiny RST button so XIAO-SENSE mounts, then retry.")
    sys.exit(1)


if __name__ == "__main__":
    main()
