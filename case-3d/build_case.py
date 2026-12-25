import bpy
import bmesh
import math
import os
from mathutils import Vector, Matrix

OUT_DIR = "/Users/mrpoule/Desktop/DEV/BIDOUILLES MAC/xiao-nrf52840-case"
os.makedirs(OUT_DIR, exist_ok=True)

# Clean scene
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.unit_settings.scale_length = 1.0

# ---------------------------------------------------------------------------
# Parametric Dimensions (all in millimeters during construction)
# ---------------------------------------------------------------------------
BODY_L = 47.6       # X: -23.8 .. +23.8
BODY_W = 30.8       # Y: -15.4 .. +15.4
BODY_R = 5.5        # outer corner radius
WALL = 2.0          # perimeter wall thickness
FLOOR_T = 1.8       # base floor thickness
ROOF_T = 1.8        # lid ceiling thickness
SPLIT_Z = 10.6      # base/lid split plane Z
TOTAL_H = 16.4      # closed total height
CLEARANCE = 0.25    # FDM snap-fit radial clearance
LIP_T = 1.0         # lid locating lip wall thickness
LIP_H = 2.2         # lid lip insertion depth below SPLIT_Z

INNER_L = BODY_L - 2 * WALL        # 43.6 mm
INNER_W = BODY_W - 2 * WALL        # 26.8 mm
INNER_R = max(BODY_R - WALL, 1.5)  # 3.5 mm

# Component specs
BAT_L, BAT_W, BAT_H = 40.0, 24.5, 5.9
BAT_CX = -0.8
BAT_Z0 = FLOOR_T

XIAO_L, XIAO_W, XIAO_PCB_H = 21.0, 17.8, 1.6
XIAO_X1 = BODY_L / 2.0 - WALL - 0.3   # +21.5 mm (0.3 mm inside front wall)
XIAO_X0 = XIAO_X1 - XIAO_L            # +0.5 mm
XIAO_CX = 0.5 * (XIAO_X0 + XIAO_X1)   # +11.0 mm
XIAO_Z0 = 8.3                         # sits cleanly above battery + 0.6 mm pad

# Exact Sense top component positions (in enclosure mm)
RST_X, RST_Y = XIAO_X1 - 3.3, +6.2
LED_X, LED_Y = XIAO_X1 - 4.0, -6.2
MIC_X, MIC_Y = XIAO_X0 + 3.2, -5.2
ANT_X, ANT_Y = XIAO_X0 + 1.6, 0.0

# ---------------------------------------------------------------------------
# Geometry Helpers (clean watertight BMesh builders)
# ---------------------------------------------------------------------------
def rounded_rect_pts(length, width, radius, segs=12):
    r = min(radius, length * 0.49, width * 0.49)
    hx = length * 0.5 - r
    hy = width * 0.5 - r
    corners = [
        ( hx,  hy, 0.0,           math.pi * 0.5),
        (-hx,  hy, math.pi * 0.5, math.pi),
        (-hx, -hy, math.pi,       math.pi * 1.5),
        ( hx, -hy, math.pi * 1.5, math.pi * 2.0),
    ]
    pts = []
    for cx, cy, a0, a1 in corners:
        for i in range(segs + 1):
            a = a0 + (a1 - a0) * (i / segs)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def make_profiled_prism(name, profiles, center_xy=(0.0, 0.0), segs=12):
    """
    profiles: list of (z, length, width, radius) from bottom to top.
    Creates a clean watertight lofted solid with zero self-intersections.
    """
    mesh = bpy.data.meshes.new(name + "_mesh")
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)

    bm = bmesh.new()
    rings = []
    cx, cy = center_xy
    for (z, l, w, r) in profiles:
        pts = rounded_rect_pts(l, w, r, segs=segs)
        ring = [bm.verts.new((cx + x, cy + y, z)) for (x, y) in pts]
        rings.append(ring)

    n = len(rings[0])
    # Side quads
    for ri in range(len(rings) - 1):
        r0 = rings[ri]
        r1 = rings[ri + 1]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((r0[i], r0[j], r1[j], r1[i]))

    # Bottom and top caps
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    return obj


def make_box(name, size_xyz, center_xyz):
    mesh = bpy.data.meshes.new(name + "_mesh")
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = size_xyz
    cx, cy, cz = center_xyz
    for v in bm.verts:
        v.co.x = v.co.x * sx + cx
        v.co.y = v.co.y * sy + cy
        v.co.z = v.co.z * sz + cz
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    return obj


def make_cylinder(name, radius, depth, center_xyz, axis='Z', segs=32):
    mesh = bpy.data.meshes.new(name + "_mesh")
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs,
        radius1=radius, radius2=radius, depth=depth
    )
    if axis == 'X':
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, 'Y'))
    elif axis == 'Y':
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, 'X'))
    cx, cy, cz = center_xyz
    bmesh.ops.translate(bm, verts=bm.verts, vec=Vector((cx, cy, cz)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    return obj


def make_cone(name, r1, r2, depth, center_xyz, segs=32):
    mesh = bpy.data.meshes.new(name + "_mesh")
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segs,
        radius1=r1, radius2=r2, depth=depth
    )
    cx, cy, cz = center_xyz
    bmesh.ops.translate(bm, verts=bm.verts, vec=Vector((cx, cy, cz)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    return obj


def bool_op(target, tool_obj, operation='DIFFERENCE', delete_tool=True):
    mod = target.modifiers.new(name="Bool", type='BOOLEAN')
    mod.operation = operation
    mod.solver = 'EXACT'
    mod.object = tool_obj
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.modifier_apply(modifier=mod.name)
    if delete_tool:
        bpy.data.objects.remove(tool_obj, do_unlink=True)
    # Clean normals
    bm = bmesh.new()
    bm.from_mesh(target.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.002)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(target.data)
    bm.free()


def check_manifold(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
    vol = bm.calc_volume()
    bm.free()
    bb = [obj.matrix_world @ Vector(b) for b in obj.bound_box]
    xs = [p.x for p in bb]; ys = [p.y for p in bb]; zs = [p.z for p in bb]
    print(f"CHECK {obj.name}: non_manifold_edges={non_manifold}, vol_mm3={vol:.1f}, "
          f"bbox_mm=({max(xs)-min(xs):.2f} x {max(ys)-min(ys):.2f} x {max(zs)-min(zs):.2f})")
    return non_manifold


def make_mat(name, rgba, roughness=0.45, metallic=0.0, transmission=0.0, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = transmission
    elif "Transmission" in bsdf.inputs:
        bsdf.inputs["Transmission"].default_value = transmission
    if emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = emission
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def assign_mat(obj, mat):
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def set_smooth_by_angle(obj, angle_deg=35.0):
    # Blender 4.x/5.x safe shading
    mesh = obj.data
    for p in mesh.polygons:
        p.use_smooth = False


# ===========================================================================
# 1. BUILD CASE BASE (Z = 0.0 .. SPLIT_Z = 10.6 mm) — 100% support-free FDM
# ===========================================================================
base = make_profiled_prism("Case_Base", [
    (0.0,     BODY_L - 2.0, BODY_W - 2.0, BODY_R - 1.0),
    (1.0,     BODY_L,       BODY_W,       BODY_R),
    (SPLIT_Z, BODY_L,       BODY_W,       BODY_R),
], segs=14)

# Sleek integrated lanyard / keychain loop at -X end (Z = 1.0 .. 7.8 mm)
lanyard_outer = make_profiled_prism("Lanyard_Outer", [
    (1.0, 8.0, 12.0, 4.0),
    (7.8, 8.0, 12.0, 4.0),
], center_xy=(-BODY_L * 0.5 - 1.2, 0.0), segs=10)
bool_op(base, lanyard_outer, 'UNION')

lanyard_hole = make_profiled_prism("Lanyard_Hole", [
    (-1.0, 3.2, 6.2, 1.5),
    (10.0, 3.2, 6.2, 1.5),
], center_xy=(-BODY_L * 0.5 - 2.2, 0.0), segs=10)
bool_op(base, lanyard_hole, 'DIFFERENCE')

# Hollow internal battery + electronics bay (Z = FLOOR_T .. SPLIT_Z + 1)
base_cavity = make_profiled_prism("Base_Cavity", [
    (FLOOR_T,      INNER_L, INNER_W, INNER_R),
    (SPLIT_Z + 1.5, INNER_L, INNER_W, INNER_R),
], segs=14)
bool_op(base, base_cavity, 'DIFFERENCE')

# Anti-rattle battery positioning corner ribs on Base floor (height 1.8 mm -> Z = 1.8 .. 3.6)
# Keeps 40.0 x 24.5 mm battery centered with 0.3 mm clearance
for sy in (-1.0, 1.0):
    for sx in (-16.0, 13.5):
        rib = make_box(
            f"Bat_Rib_{sx}_{sy}",
            (4.5, 0.85, 2.0),
            (sx, sy * (INNER_W * 0.5 - 0.4), FLOOR_T + 0.9)
        )
        bool_op(base, rib, 'UNION')

# Front +X lower support ledge under XIAO PCB edge (Z = 1.8 .. 8.3 mm, Y = -9.0 .. +9.0, X = +19.7 .. +22.2)
# Sits strictly in front of the battery (+19.2 mm) so zero interference with battery!
front_shelf = make_box(
    "Front_PCB_Shelf",
    (2.6, 17.6, XIAO_Z0 - FLOOR_T),
    (BODY_L * 0.5 - WALL - 1.1, 0.0, 0.5 * (FLOOR_T + XIAO_Z0))
)
bool_op(base, front_shelf, 'UNION')

# Cut lower half of USB-C opening in Base front +X wall (Z = 9.4 .. SPLIT_Z + 1, Y = -5.1 .. +5.1)
usbc_base_cut = make_box(
    "USBC_Base_Cut",
    (WALL + 3.0, 10.2, 4.5),
    (BODY_L * 0.5 - WALL * 0.5, 0.0, 9.4 + 2.25)
)
bool_op(base, usbc_base_cut, 'DIFFERENCE')

# Outer stepped chamfered boot recess around USB-C on +X face
usbc_recess_base = make_box(
    "USBC_Recess_Base",
    (1.4, 12.4, 4.5),
    (BODY_L * 0.5 - 0.2, 0.0, 8.6 + 2.25)
)
bool_op(base, usbc_recess_base, 'DIFFERENCE')

# 4 Snap-fit catch grooves on inside walls of Base (Z = SPLIT_Z - 1.5)
for sy in (-1.0, 1.0):
    for sx in (-10.0, 10.0):
        groove = make_box(
            f"Snap_Groove_{sx}_{sy}",
            (6.4, 0.9, 1.1),
            (sx, sy * (INNER_W * 0.5 + 0.2), SPLIT_Z - 1.45)
        )
        bool_op(base, groove, 'DIFFERENCE')

# Subtle fingernail pry-notch on -X parting edge
pry_notch = make_box(
    "Pry_Notch",
    (2.0, 8.0, 1.2),
    (-BODY_L * 0.5 + 0.2, 0.0, SPLIT_Z - 0.3)
)
bool_op(base, pry_notch, 'DIFFERENCE')

# Tactile industrial side grip grooves (5 crisp slots on +Y and -Y outer walls)
for sy in (-1.0, 1.0):
    for gx in (-8.0, -4.0, 0.0, 4.0, 8.0):
        g = make_box(
            f"Grip_{gx}_{sy}",
            (1.1, 0.8, 5.2),
            (gx, sy * (BODY_W * 0.5 + 0.15), 5.6)
        )
        bool_op(base, g, 'DIFFERENCE')


# ===========================================================================
# 2. BUILD CASE LID (Z = SPLIT_Z = 10.6 .. TOTAL_H = 16.4 mm) — prints upside-down, 0 supports
# ===========================================================================
lid = make_profiled_prism("Case_Lid", [
    (SPLIT_Z,       BODY_L,       BODY_W,       BODY_R),
    (TOTAL_H - 1.2, BODY_L,       BODY_W,       BODY_R),
    (TOTAL_H,       BODY_L - 2.4, BODY_W - 2.4, BODY_R - 1.2),
], segs=14)

# Inner locating lip descending below SPLIT_Z into Base cavity (Z = SPLIT_Z - LIP_H .. SPLIT_Z)
lip_outer_l = INNER_L - 2 * CLEARANCE   # 43.1 mm
lip_outer_w = INNER_W - 2 * CLEARANCE   # 26.3 mm
lip_outer_r = max(INNER_R - CLEARANCE, 1.2)

lip_solid = make_profiled_prism("Lid_Lip_Outer", [
    (SPLIT_Z - LIP_H, lip_outer_l - 0.5, lip_outer_w - 0.5, lip_outer_r - 0.25),
    (SPLIT_Z - LIP_H + 0.5, lip_outer_l, lip_outer_w, lip_outer_r),
    (SPLIT_Z + 0.2,   lip_outer_l,       lip_outer_w,       lip_outer_r),
], segs=14)
bool_op(lid, lip_solid, 'UNION')

# Hollow inside of Lid + Lip (leaving ROOF_T = 1.8 mm ceiling and LIP_T = 1.0 mm lip wall)
lid_cav_l = lip_outer_l - 2 * LIP_T     # 41.1 mm
lid_cav_w = lip_outer_w - 2 * LIP_T     # 24.3 mm
lid_cav_r = max(lip_outer_r - LIP_T, 1.0)

lid_cavity = make_profiled_prism("Lid_Cavity", [
    (SPLIT_Z - LIP_H - 1.0, lid_cav_l, lid_cav_w, lid_cav_r),
    (TOTAL_H - ROOF_T,      lid_cav_l, lid_cav_w, lid_cav_r),
], segs=14)
bool_op(lid, lid_cavity, 'DIFFERENCE')

# 4 Snap-fit retention bumps on Lid outer lip mating into Base grooves
for sy in (-1.0, 1.0):
    for sx in (-10.0, 10.0):
        bump = make_box(
            f"Snap_Bump_{sx}_{sy}",
            (5.6, 0.7, 0.8),
            (sx, sy * (lip_outer_w * 0.5 + 0.12), SPLIT_Z - 1.45)
        )
        bool_op(lid, bump, 'UNION')

# Internal XIAO PCB hold-down & alignment standoffs descending from Lid ceiling (Z = 9.95 .. 14.8)
# Positioned cleanly on the 4 corners of XIAO PCB outside RF shield, mic, LED & Reset button!
xiao_boss_coords = [
    (XIAO_X0 + 1.2, +XIAO_W * 0.5 - 0.6),
    (XIAO_X0 + 1.2, -XIAO_W * 0.5 + 0.6),
    (XIAO_X1 - 1.0, +XIAO_W * 0.5 - 0.5),
    (XIAO_X1 - 1.0, -XIAO_W * 0.5 + 0.5),
]
for i, (bx, by) in enumerate(xiao_boss_coords):
    boss = make_cylinder(
        f"XIAO_Boss_{i}",
        radius=1.1,
        depth=(TOTAL_H - ROOF_T + 0.3) - (XIAO_Z0 + XIAO_PCB_H + 0.05),
        center_xyz=(bx, by, 0.5 * ((TOTAL_H - ROOF_T + 0.3) + (XIAO_Z0 + XIAO_PCB_H + 0.05))),
        segs=16
    )
    bool_op(lid, boss, 'UNION')

# Two slim lateral guide rails descending from Lid roof to trap XIAO in Y (±9.15 mm) without touching battery
for sy in (-1.0, 1.0):
    rail = make_box(
        f"XIAO_Guide_{sy}",
        (16.0, 1.2, (TOTAL_H - ROOF_T + 0.3) - (XIAO_Z0 + 0.3)),
        (XIAO_CX, sy * (XIAO_W * 0.5 + 0.85), 0.5 * ((TOTAL_H - ROOF_T + 0.3) + (XIAO_Z0 + 0.3)))
    )
    bool_op(lid, rail, 'UNION')

# Cut USB-C upper arch + lip clearance on Lid +X wall (Z = 8.0 .. 13.7, Y = -5.1 .. +5.1)
usbc_lid_cut = make_box(
    "USBC_Lid_Cut",
    (WALL + LIP_T + 4.0, 10.2, 5.7),
    (BODY_L * 0.5 - 1.5, 0.0, 8.0 + 2.85)
)
bool_op(lid, usbc_lid_cut, 'DIFFERENCE')

# Outer stepped USB-C boot recess on Lid +X face (matches Base recess cleanly)
usbc_recess_lid = make_box(
    "USBC_Recess_Lid",
    (1.4, 12.4, 4.8),
    (BODY_L * 0.5 - 0.2, 0.0, 10.4 + 2.4)
)
bool_op(lid, usbc_recess_lid, 'DIFFERENCE')

# Precision Top Cutout 1: PDM Microphone countersunk acoustic port (Ø 2.2 mm + top chamfer)
mic_hole = make_cylinder("Mic_Hole", 1.15, ROOF_T + 2.0, (MIC_X, MIC_Y, TOTAL_H - ROOF_T * 0.5), segs=24)
bool_op(lid, mic_hole, 'DIFFERENCE')
mic_cs = make_cone("Mic_Countersink", 1.15, 2.0, 0.9, (MIC_X, MIC_Y, TOTAL_H - 0.35), segs=24)
bool_op(lid, mic_cs, 'DIFFERENCE')

# Precision Top Cutout 2: Reset button recessed pinhole (Ø 2.6 mm + top chamfer)
rst_hole = make_cylinder("Rst_Hole", 1.3, ROOF_T + 2.0, (RST_X, RST_Y, TOTAL_H - ROOF_T * 0.5), segs=24)
bool_op(lid, rst_hole, 'DIFFERENCE')
rst_cs = make_cone("Rst_Countersink", 1.3, 2.1, 0.85, (RST_X, RST_Y, TOTAL_H - 0.35), segs=24)
bool_op(lid, rst_cs, 'DIFFERENCE')

# Precision Top Cutout 3: RGB + Charge LED pill window (4.2 x 2.0 mm rounded slot)
led_slot = make_profiled_prism("LED_Slot", [
    (TOTAL_H - ROOF_T - 1.0, 4.2, 2.0, 0.95),
    (TOTAL_H + 1.0,          4.2, 2.0, 0.95),
], center_xy=(LED_X, LED_Y), segs=10)
bool_op(lid, led_slot, 'DIFFERENCE')

# Subtle debossed decorative tech accent groove on top roof (over battery bay, -X half)
for gy in (-5.5, -2.75, 0.0, 2.75, 5.5):
    accent = make_profiled_prism(f"Top_Accent_{gy}", [
        (TOTAL_H - 0.35, 11.0, 0.85, 0.4),
        (TOTAL_H + 0.5,  11.0, 0.85, 0.4),
    ], center_xy=(-10.5, gy), segs=8)
    bool_op(lid, accent, 'DIFFERENCE')


# ===========================================================================
# 3. CHECK MANIFOLDNESS & EXPORT READY-TO-SLICE MILLIMETER .STL FILES
# ===========================================================================
nm_base = check_manifold(base)
nm_lid = check_manifold(lid)

def export_stl_mm(obj, filepath, flip_upside_down=False):
    bpy.ops.object.select_all(action='DESELECT')
    if flip_upside_down:
        dup = obj.copy()
        dup.data = obj.data.copy()
        scene.collection.objects.link(dup)
        dup.rotation_euler = (math.pi, 0.0, 0.0)
        bpy.context.view_layer.update()
        # Drop cleanly to Z = 0
        bb = [dup.matrix_world @ Vector(b) for b in dup.bound_box]
        min_z = min(p.z for p in bb)
        dup.location.z -= min_z
        bpy.context.view_layer.update()
        dup.select_set(True)
        bpy.context.view_layer.objects.active = dup
        target = dup
    else:
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        target = obj

    if hasattr(bpy.ops.wm, "stl_export"):
        bpy.ops.wm.stl_export(filepath=filepath, export_selected_objects=True)
    else:
        bpy.ops.export_mesh.stl(filepath=filepath, use_selection=True)

    if flip_upside_down:
        bpy.data.objects.remove(target, do_unlink=True)

export_stl_mm(base, os.path.join(OUT_DIR, "xiao_case_base.stl"), flip_upside_down=False)
export_stl_mm(lid, os.path.join(OUT_DIR, "xiao_case_lid_print_ready.stl"), flip_upside_down=True)
export_stl_mm(lid, os.path.join(OUT_DIR, "xiao_case_lid_assembled.stl"), flip_upside_down=False)
print("EXPORTED STLs OK")


# ===========================================================================
# 4. BUILD REALISTIC INTERNAL HARDWARE MOCKUP (for Web 3D & CAD Viewport)
# ===========================================================================
# EEMB LP562438 500 mAh LiPo Battery
bat_body = make_profiled_prism("Battery_EEMB_500mAh", [
    (BAT_Z0,         BAT_L - 4.0, BAT_W - 0.6, 1.5),
    (BAT_Z0 + 0.6,   BAT_L - 3.4, BAT_W,       1.8),
    (BAT_Z0 + BAT_H - 0.6, BAT_L - 3.4, BAT_W, 1.8),
    (BAT_Z0 + BAT_H, BAT_L - 4.0, BAT_W - 0.6, 1.5),
], center_xy=(BAT_CX + 1.6, 0.0), segs=10)

bat_kapton = make_box(
    "Battery_Kapton_PCB",
    (3.8, BAT_W - 0.6, BAT_H - 0.4),
    (BAT_CX - BAT_L * 0.5 + 1.9, 0.0, BAT_Z0 + BAT_H * 0.5)
)

# Mated JST-PH 2.0 white connector pair in the -X wire bay
jst_plug = make_box("JST_PH_Connector", (8.2, 6.0, 4.5), (-11.0, 3.0, 10.6))

# Curved Red (+) & Black (-) battery cables (beveled curve meshes)
def make_wire(name, points, radius=0.45):
    curve_data = bpy.data.curves.new(name + "_curve", type='CURVE')
    curve_data.dimensions = '3D'
    curve_data.bevel_depth = radius
    curve_data.bevel_resolution = 4
    spline = curve_data.splines.new('NURBS')
    spline.points.add(len(points) - 1)
    for i, (x, y, z) in enumerate(points):
        spline.points[i].co = (x, y, z, 1.0)
    spline.use_endpoint_u = True
    obj = bpy.data.objects.new(name, curve_data)
    scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    return obj

wire_red = make_wire("Wire_Red", [
    (-19.0,  6.0, 5.2),
    (-18.5,  6.5, 9.8),
    (-15.0,  4.2, 10.6),
    (-7.0,   4.2, 10.6),
    ( 2.0,   2.5, 8.2),
    ( 8.0,   1.5, 8.2),
])
wire_black = make_wire("Wire_Black", [
    (-19.0,  4.5, 4.6),
    (-18.2,  4.8, 9.3),
    (-15.0,  1.8, 10.6),
    (-7.0,   1.8, 10.6),
    ( 2.0,  -0.5, 8.2),
    ( 8.0,  -1.5, 8.2),
])

# Seeed Studio XIAO nRF52840 Sense PCB + components
xiao_pcb = make_profiled_prism("XIAO_PCB", [
    (XIAO_Z0,              XIAO_L, XIAO_W, 1.0),
    (XIAO_Z0 + XIAO_PCB_H, XIAO_L, XIAO_W, 1.0),
], center_xy=(XIAO_CX, 0.0), segs=6)

# Gold castellated pin pads (7 per side at 2.54 mm pitch)
pads = []
for side in (-1.0, 1.0):
    for i in range(7):
        px = XIAO_CX + (i - 3) * 2.54
        py = side * (XIAO_W * 0.5 - 0.6)
        p = make_box(f"Pad_{side}_{i}", (1.3, 1.3, XIAO_PCB_H + 0.14), (px, py, XIAO_Z0 + XIAO_PCB_H * 0.5))
        pads.append(p)
bpy.ops.object.select_all(action='DESELECT')
for p in pads:
    p.select_set(True)
bpy.context.view_layer.objects.active = pads[0]
bpy.ops.object.join()
xiao_pads = bpy.context.view_layer.objects.active
xiao_pads.name = "XIAO_Gold_Pads"

# USB-C metallic shell
xiao_usbc = make_profiled_prism("XIAO_USBC", [
    (XIAO_Z0 + XIAO_PCB_H,       7.2, 8.9, 1.2),
    (XIAO_Z0 + XIAO_PCB_H + 3.1, 7.2, 8.9, 1.2),
], center_xy=(XIAO_X1 - 2.2, 0.0), segs=8)

# RF metallic shield can
xiao_shield = make_box(
    "XIAO_RF_Shield",
    (10.6, 10.6, 1.8),
    (XIAO_CX - 1.6, 0.0, XIAO_Z0 + XIAO_PCB_H + 0.9)
)

# Tactile Reset switch
xiao_rst = make_box("XIAO_Reset_Btn", (2.4, 1.8, 1.3), (RST_X, RST_Y, XIAO_Z0 + XIAO_PCB_H + 0.65))

# Glowing Status LEDs
xiao_leds = make_box("XIAO_LEDs", (3.2, 1.2, 0.7), (LED_X, LED_Y, XIAO_Z0 + XIAO_PCB_H + 0.35))

# Gold PDM Microphone (Sense)
xiao_mic = make_box("XIAO_PDM_Mic", (3.2, 2.4, 1.0), (MIC_X, MIC_Y, XIAO_Z0 + XIAO_PCB_H + 0.5))

# Ceramic BLE Chip Antenna
xiao_ant = make_box("XIAO_Antenna", (1.6, 3.2, 1.1), (ANT_X, ANT_Y, XIAO_Z0 + XIAO_PCB_H + 0.55))


# ===========================================================================
# 5. ASSIGN PBR MATERIALS
# ===========================================================================
mat_case_base = make_mat("Case_Base_Mat",    (0.10, 0.11, 0.13, 1.0), roughness=0.48, metallic=0.04)
mat_case_lid  = make_mat("Case_Lid_Mat",     (0.14, 0.15, 0.18, 1.0), roughness=0.42, metallic=0.05)
mat_battery   = make_mat("Battery_Foil_Mat", (0.76, 0.79, 0.82, 1.0), roughness=0.28, metallic=0.82)
mat_kapton    = make_mat("Kapton_Mat",       (0.85, 0.54, 0.04, 1.0), roughness=0.22, metallic=0.10)
mat_jst       = make_mat("JST_White_Mat",    (0.92, 0.91, 0.88, 1.0), roughness=0.45, metallic=0.0)
mat_wire_red  = make_mat("Wire_Red_Mat",     (0.82, 0.10, 0.09, 1.0), roughness=0.42, metallic=0.0)
mat_wire_blk  = make_mat("Wire_Black_Mat",   (0.05, 0.05, 0.06, 1.0), roughness=0.45, metallic=0.0)
mat_pcb       = make_mat("XIAO_PCB_Mat",     (0.04, 0.05, 0.06, 1.0), roughness=0.35, metallic=0.08)
mat_gold      = make_mat("Gold_Pad_Mat",     (0.86, 0.67, 0.22, 1.0), roughness=0.22, metallic=0.95)
mat_steel     = make_mat("Steel_Mat",        (0.78, 0.80, 0.83, 1.0), roughness=0.20, metallic=0.92)
mat_rst       = make_mat("Reset_Btn_Mat",    (0.86, 0.86, 0.88, 1.0), roughness=0.35, metallic=0.2)
mat_led       = make_mat("Status_LED_Mat",   (0.15, 0.95, 0.72, 1.0), roughness=0.15, emission=(0.15, 0.95, 0.72, 1.0), emission_strength=4.5)
mat_ant       = make_mat("Ceramic_Ant_Mat",  (0.92, 0.92, 0.90, 1.0), roughness=0.30, metallic=0.05)

assign_mat(base, mat_case_base)
assign_mat(lid, mat_case_lid)
assign_mat(bat_body, mat_battery)
assign_mat(bat_kapton, mat_kapton)
assign_mat(jst_plug, mat_jst)
assign_mat(wire_red, mat_wire_red)
assign_mat(wire_black, mat_wire_blk)
assign_mat(xiao_pcb, mat_pcb)
assign_mat(xiao_pads, mat_gold)
assign_mat(xiao_usbc, mat_steel)
assign_mat(xiao_shield, mat_steel)
assign_mat(xiao_rst, mat_rst)
assign_mat(xiao_leds, mat_led)
assign_mat(xiao_mic, mat_gold)
assign_mat(xiao_ant, mat_ant)

# Scale mm -> meters cleanly for GLB / Cycles / Three.js
for obj in list(scene.objects):
    obj.scale = (0.001, 0.001, 0.001)
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

# Export multi-part GLB for Web Three.js viewer & GemCAD Viewport
glb_path = os.path.join(OUT_DIR, "xiao_case_assembly.glb")
bpy.ops.export_scene.gltf(
    filepath=glb_path,
    export_format='GLB',
    use_selection=False,
    export_yup=True,
)
print(f"EXPORTED GLB: {glb_path}")
