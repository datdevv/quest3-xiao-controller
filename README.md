# 🎮 quest3-xiao-controller

Utilise tes **deux manettes Meta Quest 3 (Touch Plus)** directement sur **macOS / PC sans le casque VR**, grâce à une simple **Seeed Studio XIAO nRF52840 (Sense)** branchée en USB-C !

* ✅ **Firmware précompilé** (`.uf2` + `.zip` DFU) pour reflasher ta XIAO en **1 commande** si tu l'utilises sur un autre projet plus tard.
* ✅ **Appairage Quest 3 Touch Plus inclus** : implémentation complète de l'échange de clés **X25519 (`0x12`) + `PairingData` AES-128-CCM (`0x11`)** sur le protocole radio propriétaire Pulsar (2,4 GHz).
* ✅ **Mode DualShock 4 natif (`054C:09CC`)** : reconnu directement par macOS, Steam, émulateurs et navigateurs — **boutons, 2 sticks, gâchettes analogiques, grips et gyroscope/accéléromètre 6 axes à 500 Hz**.
* ✅ **SDK réutilisable** en **JavaScript (ESM / WebHID + Gamepad API)** et en **Python (accès simultané aux 2 mains + 2 IMU à 500 Hz)**.
* ✅ **Démo Bowling 3D Web** (`demos/bowling/`) jouable au mouvement avec le gyroscope Quest 3 !
* ✅ **Boîtier 3D imprimable** (`case-3d/`) sur-mesure pour XIAO nRF52840 Sense + batterie EEMB 500 mAh (`LP562438`).

---

## ⚡ 1. Reflasher la XIAO en 1 commande (même après un autre projet)

Branche ta **Seeed Studio XIAO nRF52840 (Sense)** en USB-C (câble data) et lance :

```bash
./tools/flash.sh
```

Le script détecte automatiquement l'état de la puce :
* **Déjà en mode QuestPad** → redémarre tout seul en bootloader UF2 (`XIAO-SENSE`) et met à jour.
* **Déjà montée en lecteur `XIAO-SENSE`** (double-clic sur le bouton `RST`) → copie directement `firmware/prebuilt/questpad-xiao.uf2`.
* **Sur un autre sketch Arduino / CircuitPython** → déclenche le touch 1200 bauds et flashe `firmware/prebuilt/questpad-xiao-dfu.zip` par USB Serial DFU, puis active le mode **DS4**.

*(Tu peux aussi copier manuellement `firmware/prebuilt/questpad-xiao.uf2` sur le disque `XIAO-SENSE` après un double-clic rapide sur `RST`.)*

---

## 🔗 2. Appairer tes 2 manettes Meta Quest 3 (Touch Plus)

```bash
./tools/pair.sh --both
```

Pour chaque manette, maintiens pendant **~4 secondes** jusqu'à ce que la LED clignote :
* **Manette gauche :** `Menu (≡) + Y`
* **Manette droite :** `Meta (∞) + B`

Le réseau Pulsar est sauvegardé dans la flash de la XIAO : ensuite, il suffit d'appuyer sur un bouton pour réveiller et reconnecter les manettes automatiquement !

Commandes utiles :
```bash
./tools/pair.sh --status      # Voir manettes connectées, batterie %, paquets déchiffrés
./tools/pair.sh --mode ds4    # Mode DualShock 4 (recommandé macOS / Steam / Gyro WebHID)
./tools/pair.sh --mode hid    # Mode Gamepad HID générique
./tools/pair.sh --mode xinput # Mode Xbox 360 (Windows / Linux)
```

---

## 🧩 3. Réutiliser le SDK dans n'importe quel projet

### JavaScript / Web (Three.js, React, Vite, HTML…)

Copie `sdk/js/quest3-xiao-sdk.js` (0 dépendance !) ou installe le package depuis GitHub :

```js
import { Quest3Controller } from './sdk/js/quest3-xiao-sdk.js';

const ctrl = new Quest3Controller();
ctrl.start();

// Sur un clic utilisateur → active le gyroscope + accéléromètre 500 Hz (WebHID)
button.addEventListener('click', () => ctrl.connectGyro());

// Lire les entrées à chaque frame
ctrl.on('update', (state) => {
  console.log(state.left.x, state.right.trigger, state.imu.euler, state.imu.gyro);
});

// Événement geste de lancer prêt à l'emploi (maintenir R2 → balancer → relâcher)
ctrl.on('throw', ({ speed, spin, aimAngle }) => {
  console.log('Lancer détecté !', { speed, spin, aimAngle });
});
```

### Python (les 2 mains + les 2 gyroscopes indépendants à 500 Hz)

```python
from sdk.python.quest3_xiao import Quest3Xiao

with Quest3Xiao() as q3:
    for st in q3.stream():
        print("L:", st.left.stick, st.left.gyro_dps, "R:", st.right.trigger, st.right.gyro_dps)
```

---

## 🎳 4. Lancer la démo Bowling 3D

```bash
python3 -m http.server 8787
```

Ouvre **http://127.0.0.1:8787/demos/bowling/** dans Chrome/Edge/Arc :
1. Clique sur **« Activer Gyro Quest 3 »** et sélectionne `Wireless Controller`.
2. Déplace-toi avec le **stick**, **maintiens la gâchette R2**, balance le bras vers l'avant (avec un petit twist du poignet pour l'effet !) et **relâche R2** pour lancer la boule !

---

## 📦 Contenu du dépôt

```text
quest3-xiao-controller/
├── firmware/
│   ├── prebuilt/            # .uf2, .bin, .hex et .zip DFU prêts à reflasher
│   ├── memory-xiao.x        # Layout flash Seeed XIAO nRF52840 (0x27000, S140 v7.3.0)
│   └── xiao-and-quest3.patch# Patch complet vs Jakey-Jakey/questpad
├── tools/
│   ├── flash.sh / flash.py  # Reflash 1-commande (UF2 + Serial DFU auto)
│   ├── pair.sh  / pair.py   # Appairage Quest 1/2/3 (X25519 + AES-128-CCM)
│   └── bridge.py, dm.py...  # Outils bridge série & pySerial embarqué
├── sdk/
│   ├── js/quest3-xiao-sdk.js# SDK Web ESM (Gamepad API + WebHID Gyro 500 Hz)
│   └── python/quest3_xiao.py# SDK Python dual-hand 500 Hz
├── demos/
│   └── bowling/             # Démo Bowling 3D Web (Three.js + Gyro Quest 3)
└── case-3d/                 # Boîtier 3D imprimable (Base + Couvercle 0 support)
```

## Crédits
Basé sur le travail open-source [Jakey-Jakey/questpad](https://github.com/Jakey-Jakey/questpad) (MIT / Apache-2.0) étendu ici avec le support matériel **Seeed Studio XIAO nRF52840 Sense** et l'appairage **Meta Quest 3 Touch Plus (X25519 `0x12` + AES-128-CCM `0x11`)**.
