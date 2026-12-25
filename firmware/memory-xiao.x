/* Seeed Studio XIAO nRF52840 (Sense): MBR at 0x0, S140 v7.3.0 SoftDevice to 0x27000
   (kept for the Adafruit UF2 bootloader, never enabled: forwards every interrupt and needs
   only RAM below 0x20000008), app at 0x27000, UF2 bootloader at 0xF4000.
   0xDE000 = settings, 0xDF000 = pairing record. */
MEMORY
{
  FLASH : ORIGIN = 0x00027000, LENGTH = 0xB7000
  RAM   : ORIGIN = 0x20000008, LENGTH = 0x3FFF8
}
