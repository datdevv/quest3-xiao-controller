"""quest3_xiao.py — Reusable Python SDK for BOTH Meta Quest 3 Touch Plus controllers
connected via Seeed Studio XIAO nRF52840 (QuestPad bridge).

Gives simultaneous, independent access to BOTH Left & Right controllers at up to 500 Hz:
  - buttons, thumbstick (x, y), trigger (0..1), grip (0..1), capacitive touch, battery %
  - BOTH 6-axis IMUs (accel in g, gyro in deg/s)

Quick start:
    from quest3_xiao import Quest3Xiao

    with Quest3Xiao() as q3:
        for state in q3.stream():
            print("L:", state.left.stick, "R gyro:", state.right.gyro)
"""
from dataclasses import dataclass, field
import os
import struct
import sys

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(_ROOT, "tools"))
sys.path.insert(0, os.path.join(_ROOT, "tools", "vendor"))

from bridge import Bridge
from mapping import Hand, LOG_ITEM_LEN


@dataclass
class ControllerState:
    connected: bool = False
    battery: int = 0
    buttons: int = 0
    touch: int = 0
    stick: tuple = (0.0, 0.0)      # -1.0 .. +1.0
    trigger: float = 0.0           # 0.0 .. 1.0
    grip: float = 0.0              # 0.0 .. 1.0
    accel_g: tuple = (0.0, 0.0, 0.0)     # g (1024 LSB/g)
    gyro_dps: tuple = (0.0, 0.0, 0.0)    # deg/s (8.192 LSB/dps)

    @property
    def a_or_x(self): return bool(self.buttons & 0x01)
    @property
    def b_or_y(self): return bool(self.buttons & 0x02)
    @property
    def stick_click(self): return bool(self.buttons & 0x04)
    @property
    def menu_or_meta(self): return bool(self.buttons & 0x08)


@dataclass
class DualState:
    left: ControllerState = field(default_factory=ControllerState)
    right: ControllerState = field(default_factory=ControllerState)


class Quest3Xiao:
    def __init__(self, port=None):
        self._port = port
        self._bridge = None
        self._hands = {}
        self.state = DualState()

    def __enter__(self):
        self._bridge = Bridge(self._port)
        # Seed already-connected slots
        for side, slot in self._bridge.link_slots().items():
            self._hands[slot] = (side, Hand())
            getattr(self.state, side).connected = True
        return self

    def __exit__(self, *_):
        if self._bridge:
            self._bridge.s.close()

    def stream(self, timeout=None):
        """Yield updated DualState whenever either Quest 3 controller transmits."""
        for f in self._bridge.frames(timeout=timeout):
            kind = f[0]
            if kind == 0xA0:
                slot, dev_type = f[1], struct.unpack_from("<I", f, 10)[0]
                side = "right" if (dev_type & 0x10000) else "left"
                self._hands[slot] = (side, Hand())
                getattr(self.state, side).connected = True
            elif kind == 0xA2:
                info = self._hands.pop(f[1], None)
                if info:
                    getattr(self.state, info[0]).connected = False
            elif kind == 0xA1 and f[3] == 1 and f[1] in self._hands:
                payload = f[4:]
                if len(payload) >= 3 + LOG_ITEM_LEN and (payload[2] & 0x40):
                    side, h = self._hands[f[1]]
                    h.update(payload[3 + LOG_ITEM_LEN :])
                    cs = getattr(self.state, side)
                    cs.connected = True
                    cs.battery = h.battery or 0
                    cs.buttons = h.buttons
                    cs.touch = h.touch
                    cs.stick = (max(-1.0, min(1.0, h.stick[0] / 32000.0)), max(-1.0, min(1.0, h.stick[1] / 32000.0)))
                    cs.trigger = round(h.trigger / 4095.0, 4)
                    cs.grip = round(h.grip / 4095.0, 4)
                    cs.accel_g = tuple(round(v / 1024.0, 4) for v in h.accel)
                    cs.gyro_dps = tuple(round(v / 8.192, 2) for v in h.gyro)
                    yield self.state


if __name__ == "__main__":
    with Quest3Xiao() as q3:
        print("Streaming Quest 3 Touch Plus controllers (Ctrl+C to stop)...")
        n = 0
        for st in q3.stream():
            n += 1
            if n % 25 == 0:
                print(
                    f"L[conn={st.left.connected} trig={st.left.trigger:.2f} stick={st.left.stick[0]:+.2f},{st.left.stick[1]:+.2f} gyro={st.left.gyro_dps}] | "
                    f"R[conn={st.right.connected} trig={st.right.trigger:.2f} stick={st.right.stick[0]:+.2f},{st.right.stick[1]:+.2f} gyro={st.right.gyro_dps}]"
                )
