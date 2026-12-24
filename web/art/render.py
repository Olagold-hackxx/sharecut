"""Models and renders ShareCut's own pictures with Blender (pip install bpy==5.3.1, Python 3.13).

    python web/art/render.py OUT_DIR [scale] [name ...]     names: stall zobo jollof charger tote coin wallet stand ribbon
"""
import math, os, random, sys
import bpy
from mathutils import Vector

OUT, SCALE = sys.argv[1], float(sys.argv[2]) if len(sys.argv) > 2 else 1
WANT = sys.argv[3:] or ["stall", "zobo", "jollof", "charger", "tote", "coin", "wallet", "stand", "ribbon"]
R = random.Random(7)
os.makedirs(OUT, exist_ok=True)


def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c) + (1,)


def mat(col, rough=.55, metal=0, emit=0, glass=0, bump=0, img=None, coat=0):
    m = bpy.data.materials.new("m")
    m.use_nodes = True
    t = m.node_tree
    b = t.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = lin(col)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Transmission Weight"].default_value = glass
    b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = lin(col)
        b.inputs["Emission Strength"].default_value = emit
    if img:
        tex = t.nodes.new("ShaderNodeTexImage")
        tex.image = img
        t.links.new(tex.outputs[0], b.inputs["Base Color"])
    if bump:
        n = t.nodes.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = bump
        k = t.nodes.new("ShaderNodeBump")
        k.inputs["Strength"].default_value = .35
        k.inputs["Distance"].default_value = .02
        t.links.new(n.outputs[0], k.inputs["Height"])
        t.links.new(k.outputs[0], b.inputs["Normal"])
    return m


def image(w, h, fn):
    """fn(u, v) -> hex colour, u and v from 0 to 1."""
    im = bpy.data.images.new("i", w, h)
    px = []
    cache = {}
    for y in range(h):
        for x in range(w):
            c = fn((x + .5) / w, (y + .5) / h)
            if c not in cache:
                cache[c] = [int(c[i:i + 2], 16) / 255 for i in (1, 3, 5)] + [1]
            px += cache[c]
    im.pixels = px
    im.pack()
    return im


def ankara(u, v):
    u, v = u * 4 % 1 - .5, v * 4 % 1 - .5
    r, a = math.hypot(u, v), math.atan2(v, u)
    if r < .07: return "#fff0d8"
    if r < .13: return "#cf3a1e"
    if r < .30 + .07 * math.cos(8 * a): return "#f6a81c"
    if r < .40: return "#12564f"
    if r < .45: return "#fff0d8"
    return "#cf3a1e" if (abs(u) + abs(v)) > .84 else "#0d3d3a"


def fake_qr(u, v):
    n = 25
    x, y = int(u * n) - 2, int(v * n) - 2
    if not (0 <= x < 21 and 0 <= y < 21): return "#ffffff"
    for cx, cy in ((3, 3), (3, 17), (17, 17)):
        d = max(abs(x - cx), abs(y - cy))
        if d <= 4: return "#1b1512" if d in (0, 1, 3) else "#ffffff"
    return "#1b1512" if (x * 7919 + y * 104729 + x * y * 31) % 5 < 2 else "#ffffff"


def put(ob, m, smooth=True):
    ob.data.materials.append(m)
    if smooth:
        for p in ob.data.polygons: p.use_smooth = True
    return ob


def mod_bevel(ob, w, seg=4):
    b = ob.modifiers.new("b", "BEVEL"); b.width = w; b.segments = seg; b.limit_method = "ANGLE"
    return ob


def box(m, loc, size, bevel=.02, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.object; o.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False)
    return put(mod_bevel(o, bevel), m)


def ball(m, loc, r, sq=(1, 1, 1), rot=(0, 0, 0)):
    me = m.get("ball") and bpy.data.meshes[m["ball"]]
    if not me:
        n, k = 32, 16
        v = [(math.sin(math.pi * j / k) * math.cos(6.28319 * i / n), math.sin(math.pi * j / k) * math.sin(6.28319 * i / n), math.cos(math.pi * j / k)) for j in range(k + 1) for i in range(n)]
        me = bpy.data.meshes.new("ball")
        me.from_pydata(v, [], [(j * n + i, (j + 1) * n + i, (j + 1) * n + (i + 1) % n, j * n + (i + 1) % n) for j in range(k) for i in range(n)])
        uv = me.uv_layers.new()
        for q in me.polygons:
            q.use_smooth = True
            for l, (du, dv) in zip(q.loop_indices, ((0, 0), (0, 1), (1, 1), (1, 0))): uv.data[l].uv = ((q.index % n + du) / n, 1 - (q.index // n + dv) / k)
        me.materials.append(m); m["ball"] = me.name
    o = bpy.data.objects.new("ball", me); bpy.context.collection.objects.link(o)
    o.location, o.scale, o.rotation_euler = loc, [r * q for q in sq], rot
    return o


def cyl(m, loc, r, h, bevel=.01, rot=(0, 0, 0), seg=48):
    bpy.ops.mesh.primitive_cylinder_add(vertices=seg, radius=r, depth=h, location=loc, rotation=rot)
    return put(mod_bevel(bpy.context.object, bevel), m)


def mesh(m, verts, faces, solid=0, sub=0, uv=None, smooth=True):
    me = bpy.data.meshes.new("x"); me.from_pydata(verts, [], faces); me.update()
    o = bpy.data.objects.new("x", me); bpy.context.collection.objects.link(o)
    if uv:
        l = me.uv_layers.new()
        for lp in me.loops: l.data[lp.index].uv = uv[lp.vertex_index]
    if solid:
        s = o.modifiers.new("s", "SOLIDIFY"); s.thickness = solid; s.offset = 0
    if sub:
        s = o.modifiers.new("d", "SUBSURF"); s.levels = s.render_levels = sub
    return put(o, m, smooth)


def lathe(m, loc, prof, seg=56):
    v = [(r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg), z) for r, z in prof for i in range(seg)]
    f = [(j * seg + i, j * seg + (i + 1) % seg, (j + 1) * seg + (i + 1) % seg, (j + 1) * seg + i) for j in range(len(prof) - 1) for i in range(seg)]
    top = max(z for _, z in prof) or 1
    o = mesh(m, v, f, sub=1, uv=[(abs(i / seg * 2 - 1) * 1.5, z / top) for _, z in prof for i in range(seg)]); o.location = loc
    return o


def tube(m, pts, r, taper=None):
    c = bpy.data.curves.new("c", "CURVE"); c.dimensions = "3D"; c.bevel_depth = r; c.bevel_resolution = 5; c.use_fill_caps = True
    s = c.splines.new("NURBS"); s.points.add(len(pts) - 1); s.use_endpoint_u = True; s.order_u = 3
    for i, (p, q) in enumerate(zip(s.points, pts)):
        p.co = (*q, 1)
        p.radius = 1 + (taper - 1) * i / (len(pts) - 1) if taper else 1
    o = bpy.data.objects.new("c", c); bpy.context.collection.objects.link(o); c.materials.append(m)
    return o


def group(fn, loc=(0, 0, 0), scale=1, rot=(0, 0, 0)):
    """Runs fn and places everything it made as one thing."""
    before = set(bpy.data.objects)
    fn()
    e = bpy.data.objects.new("g", None); bpy.context.collection.objects.link(e)
    for o in set(bpy.data.objects) - before - {e}:
        if o.parent is None: o.parent = e
    e.location, e.scale, e.rotation_euler = loc, (scale,) * 3, rot
    return e


# ---- things for sale -------------------------------------------------------

def zobo(col="#8f0f2e", cap="#f6a81c", label=True):
    lathe(mat(col, .12, coat=1), (0, 0, 0), [(0, 0), (.30, 0), (.33, .04), (.33, .62), (.31, .78), (.16, .98), (.135, 1.05), (.135, 1.16)])
    cyl(mat(cap, .4), (0, 0, 1.20), .155, .14, .02)
    if label:
        cyl(mat("#fff3e2", .7), (0, 0, .36), .336, .30, .004)
        ball(mat("#cf3a1e", .6), (0, -.325, .36), .10, (1, .2, 1))


def jollof():
    lathe(mat("#fff6ea", .25, coat=1), (0, 0, 0), [(0, 0), (.30, 0), (.32, .05), (.55, .22), (.68, .42), (.71, .44), (.66, .42), (.50, .26), (0, .22)])
    lathe(mat("#cf3a1e", .3), (0, 0, 0), [(.655, .372), (.672, .385), (.70, .43), (.72, .44)])
    ball(mat("#d9501a", .7), (0, 0, .36), .58, (1, 1, .32))
    rice = [mat(c, .5) for c in ("#e8641f", "#d9501a", "#f07d2c")]
    for i in range(420):
        a, r = R.random() * 6.283, .60 * math.sqrt(R.random())
        z = .37 + .20 * (1 - (r / .62) ** 2) + R.uniform(-.015, .02)
        ball(rice[i % 3], (r * math.cos(a), r * math.sin(a), z), .032, (1.9, .85, .85), (R.random(), R.random(), R.random() * 6))
    skin = mat("#a5501c", .28, coat=.6, bump=14)
    ball(skin, (.16, -.06, .70), .24, (1.15, .85, .85), (0, -.5, .3))
    tube(mat("#f7e8d0", .5), [(.33, -.02, .80), (.50, .03, .92), (.57, .05, .97)], .036)
    ball(mat("#f7e8d0", .5), (.60, .02, .99), .052); ball(mat("#f7e8d0", .5), (.575, .10, 1.0), .05)
    for x, y in ((-.34, -.22), (-.22, -.36), (-.40, -.02)):
        cyl(mat("#d8231c", .25, coat=.5), (x, y, .56), .10, .035, .012, (.5, -.5, 0))
    for x, y, a in ((-.1, -.32, .4), (-.05, .1, 2)):
        ball(mat("#3f8a34", .5), (x, y, .60), .09, (1.2, .5, .15), (.4, .2, a))


def charger():
    w = mat("#fffaf2", .28, coat=.7)
    box(w, (0, 0, .42), (.62, .46, .74), .13)
    for x in (-.14, .14): box(mat("#c9ccd0", .25, 1), (x, 0, .88), (.05, .13, .26), .015)
    box(mat("#2a2320", .5), (0, -.225, .27), (.24, .04, .085), .03)
    bolt = [(.05, .16), (-.11, -.03), (-.01, -.03), (-.05, -.17), (.11, .03), (.01, .03)]
    mesh(mat("#cf3a1e", .4), [(x, -.236, z + .56) for x, z in bolt], [(0, 1, 2, 5), (5, 2, 3, 4)], solid=.02, smooth=False)
    cable = mat("#f6a81c", .45)
    tube(cable, [(0, -.22, .27), (0, -.45, .26), (.1, -.62, .05), (.55, -.55, .045), (.78, -.1, .045), (.62, .35, .045), (.95, .42, .045), (1.05, .1, .045)], .036)
    box(w, (1.05, 0, .05), (.13, .24, .09), .03)
    box(mat("#c9ccd0", .25, 1), (1.05, -.15, .05), (.09, .10, .05), .02)


ANK = image(256, 256, ankara)


def tote():
    m = mat("#ffffff", .8, img=ANK)
    n, k = 16, 16
    for side in (-1, 1):
        v, uv = [], []
        for j in range(k + 1):
            for i in range(n + 1):
                u, t = i / n, j / k
                puff = math.sin(math.pi * u) * (.24 * (1 - t) ** .5 + .05) if 0 < u < 1 else 0
                v.append(((u - .5) * (1.02 + .12 * t), side * puff, t * 1.02 + .02 * math.sin(u * 9) * t))
                uv.append((u, t))
        mesh(m, v, [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i) for j in range(k) for i in range(n)], solid=.02, uv=uv)
    s = mat("#5b2c16", .5)
    for y in (-.07, .07):
        tube(s, [(-.26, y * 1.5, .82), (-.27, y, 1.1), (-.2, y, 1.5), (0, y, 1.62), (.2, y, 1.5), (.27, y, 1.1), (.26, y * 1.5, .82)], .03)


def coin():
    g = mat("#ffb81f", .22, .55, coat=.6)
    up = (math.pi / 2, 0, 0)
    cyl(g, (0, 0, 0), .8, .17, .05, up, 96)
    bpy.ops.mesh.primitive_torus_add(major_radius=.67, minor_radius=.045, location=(0, -.085, 0), rotation=up, major_segments=96)
    put(bpy.context.object, g)
    a = [math.radians(90 - i * 72 / 14) for i in range(15)]
    v = [(.04, -.10, .06)] + [(.04 + .56 * math.cos(x), -.10, .06 + .56 * math.sin(x)) for x in a]
    mod_bevel(mesh(mat("#d63c1e", .3, coat=.6), v, [tuple(range(16))], solid=.10, smooth=False), .02)


def wallet():
    leather = mat("#1f4a3d", .42, bump=40, coat=.25)
    for i, c in enumerate(("#d63c1e", "#ffb81f", "#fff3e2")):
        box(mat(c, .4), (-.06 + i * .05, .10 - i * .07, .60 + (2 - i) * .10), (1.02, .02, .7), .008, (0, .05 - i * .03, 0))
    box(leather, (0, .16, .46), (1.34, .10, .92), .05)
    box(leather, (0, -.14, .42), (1.34, .16, .84), .07)
    box(leather, (0, .02, .06), (1.34, .34, .12), .05)
    box(mat("#2b6352", .4, coat=.3), (.52, -.23, .44), (.42, .08, .26), .04)
    cyl(mat("#ffb81f", .2, .8), (.44, -.28, .44), .06, .05, .015, (math.pi / 2, 0, 0))


def stand():
    box(mat("#cf3a1e", .4, coat=.4), (0, 0, .55), (.86, .07, 1.1), .06, (-.14, 0, 0))
    o = mesh(mat("#ffffff", .6, img=image(125, 125, fake_qr)), [(-.32, 0, 0), (.32, 0, 0), (.32, 0, .64), (-.32, 0, .64)], [(0, 1, 2, 3)], uv=[(0, 0), (1, 0), (1, 1), (0, 1)], smooth=False)
    o.location, o.rotation_euler = (0, -.092, .22), (-.14, 0, 0)
    box(mat("#fff3e2", .6), (0, .07, .98), (.50, .06, .07), .02, (-.14, 0, 0)).location = (0, -.10, .97)
    box(mat("#8a4a24", .6), (0, .06, .04), (.92, .42, .08), .03)


def ribbon():
    """A fat grooved tube that loops behind the printed QR card."""
    key = [Vector(q) for q in ((-3.4, 0, 3.6), (-1.7, .1, 3.3), (.6, .2, 3.0), (2.1, .1, 2.0), (1.5, -.1, .7), (-.6, -.2, .35), (-2.0, 0, -.5), (-1.7, .2, -1.9), (.2, .3, -2.3), (1.9, .1, -2.9), (2.2, 0, -4.4))]
    pts = []
    for a, b, c, d in zip([key[0]] + key, key, key[1:], key[2:] + [key[-1]]):
        for i in range(70):
            t = i / 70
            pts.append(.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    n, v, f, dist = 72, [], [], 0
    for j, q in enumerate(pts):
        tan = (pts[min(j + 1, len(pts) - 1)] - pts[max(j - 1, 0)]).normalized()
        side = tan.cross(Vector((0, 1, 0))).normalized(); up = side.cross(tan)
        for i in range(n):
            a = 6.28319 * i / n
            rr = .56 * (1 + .035 * math.cos(24 * a))
            v.append(q + rr * (math.cos(a) * side + math.sin(a) * up))
        if j: f += [((j - 1) * n + i, (j - 1) * n + (i + 1) % n, j * n + (i + 1) % n, j * n + i) for i in range(n)]
    mesh(mat("#ff5a30", .5), v, f)


# ---- the shop at golden hour ----------------------------------------------

def person():
    skin = mat("#5a2f1c", .45, coat=.15)
    cloth = mat("#ffffff", .8, img=ANK)
    lathe(cloth, (0, 0, 0), [(0, 0), (.40, 0), (.40, .3), (.36, .62), (.40, .86), (.30, 1.02), (.12, 1.08), (0, 1.08)])
    cyl(skin, (0, 0, 1.12), .105, .2)
    ball(skin, (0, -.02, 1.38), .245, (.92, .95, 1.08))
    ball(skin, (0, -.255, 1.355), .042, (1, .8, .9))
    dark = mat("#1b1010", .3)
    for x in (-.088, .088):
        ball(dark, (x, -.232, 1.415), .025, (1, .6, 1.2))
        tube(dark, [(x - .04, -.225, 1.475), (x, -.24, 1.49), (x + .04, -.225, 1.475)], .009)
        ball(mat("#f6a81c", .2, .8), (x * 2.65, -.03, 1.30), .035)
    tube(mat("#fff3e2", .4), [(-.075, -.212, 1.29), (-.03, -.236, 1.262), (.03, -.236, 1.262), (.075, -.212, 1.29)], .016)
    wrap = mat("#f6a81c", .6)
    ball(wrap, (0, .04, 1.55), .265, (1.02, 1, .72))
    for x, a in ((-.09, -.5), (.09, .5)): ball(wrap, (x, .0, 1.77), .15, (.62, .5, 1.1), (0, a, 0))
    for s in (-1, 1):
        ball(cloth, (s * .36, -.02, .88), .15, (1, 1, 1.25), (0, s * -.3, 0))
        tube(skin, [(s * .40, -.04, .78), (s * .50, -.18, .60), (s * .34, -.42, .50)], .068)
        ball(skin, (s * .31, -.45, .50), .078)


def palm(x, y, h, lean):
    trunk = mat("#7a4a2b", .8, bump=30)
    tube(trunk, [(x, y, 0), (x + lean * .3, y, h * .5), (x + lean, y, h)], .15, .6)
    greens = [mat(c, .55) for c in ("#2f6b3a", "#3f8144", "#5a9447")]
    for i in range(13):
        a = i / 13 * 6.283 + .2
        L, d = h * .42, R.uniform(.5, 1.0)
        v, f = [], []
        for j in range(12):
            t = j / 11
            r, z, w = L * t, h + .35 * math.sin(t * 2.4) - d * t * t * 1.3, .26 * math.sin(math.pi * min(1, t * .93 + .06)) ** .7 + .01
            cx, cy = x + lean + r * math.cos(a), y + r * math.sin(a)
            nx, ny = -math.sin(a) * w, math.cos(a) * w
            v += [(cx - nx, cy - ny, z - .11), (cx, cy, z), (cx + nx, cy + ny, z - .11)]
            if j: b = j * 3; f += [(b - 3, b - 2, b + 1, b), (b - 2, b - 1, b + 2, b + 1)]
        mesh(greens[i % 3], v, f, solid=.02)


def house(x, y, w, d, h, wall, roof):
    box(mat(wall, .85), (x, y, h / 2), (w, d, h), .04)
    v = [(x - w * .57, y - d * .6, h), (x + w * .57, y - d * .6, h), (x + w * .57, y + d * .6, h), (x - w * .57, y + d * .6, h), (x - w * .3, y, h + .9), (x + w * .3, y, h + .9)]
    mesh(mat(roof, .7), v, [(0, 1, 5, 4), (1, 2, 5), (2, 3, 4, 5), (3, 0, 4)], solid=.06, smooth=False)
    glow = mat("#ffd08a", .5, emit=1.2)
    for i in (-1, 1): box(glow, (x + i * w * .24, y - d / 2, h * .55), (w * .16, .05, h * .28), .02)
    box(mat("#5b2c16", .7), (x, y - d / 2, h * .28), (w * .15, .05, h * .55), .02)


def stall():
    wood, dark = mat("#a8622f", .55, bump=8), mat("#5b2c16", .6, bump=8)
    # ground, path and far hills
    box(mat("#e8b06c", .95, bump=3), (0, 30, -.05), (120, 90, .1), .01)
    box(mat("#f6d3a0", .95, bump=5), (0, -3.6, .0), (5.4, 6.2, .06), .03)
    for x, y, r, c in ((-13, 34, 9, "#8a9a5a"), (6, 40, 12, "#a3a663"), (22, 36, 9, "#7c9158")): ball(mat(c, .95), (x, y, -4), r, (1.9, 1, .75))
    house(-5.6, 9, 4, 3, 2.7, "#f5d3a4", "#b9482a"); house(5.4, 10, 3.8, 3, 3.1, "#e9886a", "#7d3520"); house(.2, 14, 4.4, 3, 3.6, "#fbe6c6", "#c65a35")
    palm(-3.7, 4.2, 5.1, -.5); palm(3.9, 3.6, 4.3, .55); palm(8.4, 13, 6.6, .4); palm(-9, 14, 7, -.4)
    green = [mat(c, .7) for c in ("#3f7d40", "#5b9a48", "#2f6b3a")]
    for x, y in ((-2.75, .9), (2.8, 1.0), (-3.4, 1.8), (3.6, 1.9)):
        for i in range(26):
            ball(green[i % 3], (x + R.gauss(0, .3), y + R.gauss(0, .24), .12 + abs(R.gauss(0, .3))), R.uniform(.1, .2))
        for i in range(9): ball(mat(R.choice(["#ff7d5c", "#ffc23c", "#fff3e2"]), .6), (x + R.gauss(0, .34), y - .32, .35 + abs(R.gauss(0, .24))), .055)
    # frame, counter, back wall
    for x in (-1.95, 1.95):
        for y, z in ((-.75, 3.16), (.85, 3.6)): box(wood, (x, y, z / 2), (.12, .12, z), .025)
    for i in range(12): box(mat(R.choice(["#1f4a3d", "#235244", "#1b4337"]), .5, bump=9), (-1.82 + i * .331, -.70, .50), (.318, .08, .88), .014)
    box(wood, (0, -.45, 1.0), (4.2, .86, .10), .03)
    for i in range(7): box(mat(R.choice(["#c98a4e", "#c07f45", "#d2935a"]), .7, bump=7), (0, .90, .32 + i * .47), (3.8, .05, .45), .012)
    cols = [("#8f0f2e", "#f6a81c"), ("#f08a1d", "#fff3e2"), ("#2f6b3a", "#cf3a1e"), ("#c9341a", "#ffc23c")]
    for row, z in enumerate((1.62, 2.18)):
        box(dark, (0, .70, z), (3.7, .36, .06), .015)
        for i in range(12):
            x = -1.68 + i * .305
            c = cols[(i // 3 + row * 2) % 4]
            if -.45 < x < .65: continue  # keeps the wall plain behind the shopkeeper's face
            if (i // 3 + row) % 2: group(lambda c=c: zobo(*c, label=i % 3 == 1), (x, .66, z + .03), .37)
            else:
                cyl(mat(c[0], .35, coat=.4), (x, .66, z + .17), .115, .28, .02); cyl(mat(c[1], .6), (x, .66, z + .17), .118, .12, .004)
    # awning: a gentle curve, striped, with scallops
    red, cream = mat("#dd4424", .75), mat("#fff1de", .75)
    n, w = 11, 4.7 / 11
    for i in range(n):
        x0, m = -2.35 + i * w, red if i % 2 == 0 else cream
        v = []
        for j in range(9):
            t = j / 8
            y, z = 1.1 - 2.55 * t, 3.75 - .52 * t - .22 * t * t + .06 * math.sin(math.pi * t)
            v += [(x0, y, z), (x0 + w, y, z)]
        mesh(m, v, [(2 * j, 2 * j + 1, 2 * j + 3, 2 * j + 2) for j in range(8)], solid=.05)
        c = [(x0, -1.46, 3.02), (x0 + w, -1.46, 3.02)] + [(x0 + w / 2 + w / 2 * math.cos(math.pi * q / 14), -1.48, 2.80 - w / 2 * math.sin(math.pi * q / 14)) for q in range(15)]
        mesh(m, c, [tuple([0, 1] + list(range(2, 17)))], solid=.05, smooth=False)
    # string of bulbs under the awning
    wire = [(-2.2 + 4.4 * i / 20, -1.3, 2.74 - .15 * abs(math.sin(i / 20 * math.pi * 3))) for i in range(21)]
    tube(dark, wire, .010)
    bulb = mat("#ffcf73", .3, emit=9)
    for i in range(1, 20, 2): ball(bulb, (wire[i][0], -1.3, wire[i][2] - .06), .048, (1, 1, 1.2))
    # on the counter
    group(person, (.10, .10, .66), 1.08)
    top = 1.05
    group(stand, (-1.02, -.60, top), .78, (0, 0, .16))
    group(jollof, (1.12, -.58, top), .50)
    for i, c in enumerate(cols[:3]): group(lambda c=c: zobo(*c), (1.60 + (i % 2) * .17 - .05, -.62 + i * .19, top), .47)
    fruit = [mat(c, .4, coat=.3, bump=50) for c in ("#f58a1b", "#ff9d2e", "#ef7a12")]
    def crate(x, y, z, rot, colr, r):
        def f():
            for s in (-1, 1):
                for k in (0, 1):
                    box(wood, (0, s * .27, .09 + k * .17), (.92, .035, .14), .01); box(wood, (s * .45, 0, .09 + k * .17), (.035, .55, .14), .01)
            box(dark, (0, 0, .03), (.9, .54, .03), .005)
            for l in range(3):
                for a in range(5 - l):
                    for b in range(3 - (l > 1)):
                        ball(R.choice(colr), ((a - (4 - l) / 2) * .172 + R.uniform(-.01, .01), (b - (2 - (l > 1)) / 2) * .17, .20 + l * .115), r, (1, 1, .94))
        group(f, (x, y, z), 1, (0, 0, rot))
    crate(-.28, -1.30, 0, .06, fruit, .092)
    crate(.98, -1.30, 0, -.06, [mat(c, .25, coat=.6) for c in ("#d8231c", "#e2381f", "#c41c18")], .09)
    group(tote, (-1.40, -1.32, .03), .76, (0, 0, .2))


# ---- cameras and light -----------------------------------------------------

def clear():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    global ANK
    ANK = image(256, 256, ankara)


def look(cam, at):
    cam.rotation_euler = (Vector(at) - cam.location).to_track_quat("-Z", "Y").to_euler()


def camera(loc, at, lens):
    c = bpy.data.cameras.new("c"); o = bpy.data.objects.new("c", c); bpy.context.collection.objects.link(o)
    o.location = loc; c.lens = lens; look(o, at); bpy.context.scene.camera = o
    return c


def light(kind, loc, at, power, col, size):
    l = bpy.data.lights.new("l", kind); o = bpy.data.objects.new("l", l); bpy.context.collection.objects.link(o)
    o.location = loc; look(o, at); l.energy = power; l.color = lin(col)[:3]
    if kind == "SUN": l.angle = size
    else: l.size = size


def world(sky):
    w = bpy.data.worlds.new("w"); bpy.context.scene.world = w; w.use_nodes = True
    t = w.node_tree; bg = t.nodes["Background"]
    if not sky:
        bg.inputs[0].default_value = lin("#fff2e2"); bg.inputs[1].default_value = .75
        return
    co, sep, ramp = t.nodes.new("ShaderNodeTexCoord"), t.nodes.new("ShaderNodeSeparateXYZ"), t.nodes.new("ShaderNodeValToRGB")
    t.links.new(co.outputs["Generated"], sep.inputs[0]); t.links.new(sep.outputs[2], ramp.inputs[0]); t.links.new(ramp.outputs[0], bg.inputs[0])
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = .0, lin("#ffd98c"); e[1].position, e[1].color = .60, lin("#5ea9cc")
    for p, c in ((.07, "#ffc58e"), (.17, "#fbd0b4"), (.30, "#a8d0dc")): e.new(p).color = lin(c)
    bg.inputs[1].default_value = 1.15


def shoot(name, w, h, samples, alpha):
    s = bpy.context.scene
    s.render.engine = "CYCLES"; s.cycles.samples = samples; s.cycles.use_denoising = True; s.cycles.max_bounces = 6
    s.cycles.use_adaptive_sampling = True; s.cycles.adaptive_threshold = .03
    s.render.film_transparent = alpha
    s.render.resolution_x, s.render.resolution_y = int(w * SCALE), int(h * SCALE)
    s.view_settings.view_transform = "AgX"; s.view_settings.look = "AgX - Punchy"; s.view_settings.exposure = .75 if not alpha else 1.0
    s.render.image_settings.file_format = "PNG"
    s.render.filepath = os.path.join(OUT, name + ".png")
    bpy.ops.render.render(write_still=True)


for name in WANT:
    R.seed(7); clear()
    if name == "stall":
        stall()
        world(True)
        light("SUN", (-7, -6, 4.2), (0, 0, 1), 6.4, "#ffc98c", .03)
        light("AREA", (1.2, -.6, 2.3), (0, .3, 1.2), 26, "#ffcf8a", 1.6)
        # a soft pink cloud bank
        puff = mat("#fff3e8", 1, emit=.22)
        for x, z, k in ((-13, 24, 1.25), (9, 27.5, 1), (17, 20.5, .8), (-19, 17.5, .7), (-1, 32, .7)):
            for i in range(13):
                a = R.uniform(-1, 1)
                ball(puff, (x + a * 5.2 * k, 60 + R.uniform(-1, 1), z + R.uniform(0, 2.1) * (1 - a * a) * k), (1.0 + 1.25 * (1 - a * a)) * k, (1.15, 1, .92))
        camera((-.9, -9.6, 2.35), (0, 0, 2.0), 45)
        shoot("stall", 1200, 1400, 80, False)
        continue
    view = {"zobo": ((0, -4.4, 1.5), (0, 0, .62), 82), "jollof": ((0, -4.2, 2.3), (0, 0, .42), 82), "charger": ((.2, -4.6, 2.2), (.27, 0, .40), 82),
            "tote": ((.5, -5.4, 1.5), (0, 0, .78), 82), "coin": ((0, -5, .5), (0, 0, 0), 82), "wallet": ((0, -5, 1.6), (0, 0, .52), 82), "stand": ((0, -5, 1.2), (0, 0, .52), 95), "ribbon": ((0, -14, 0), (0, 0, 0), 62)}[name]
    turn = {"zobo": .0, "coin": .5, "wallet": .35, "tote": .15, "stand": .3, "ribbon": 0, "charger": -.25, "jollof": 0}[name]
    group(globals()[name], rot=(.08 if name == "coin" else 0, -.12 if name in ("coin", "wallet") else 0, turn))
    world(False)
    light("AREA", (-3, -3.5, 4), (0, 0, .4), 260, "#fff0dc", 2)
    light("AREA", (3.5, -1, 2), (0, 0, .4), 70, "#ffc9a0", 3)
    light("AREA", (0, 3, 3), (0, 0, .5), 120, "#ffffff", 2)
    camera(*view)
    shoot(name, *((900, 1200) if name == "ribbon" else (480, 480)), 96, True)
