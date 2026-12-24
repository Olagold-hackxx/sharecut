"""Models and renders ShareCut's own pictures with Blender (pip install bpy==5.3.1, Python 3.13).

    python web/art/render.py OUT_DIR [name ...]     names: market, or any of ICONS below

Then web/art/pack.py turns the renders into the pictures the pages use.
"""
import math, os, random, sys
import bpy
from mathutils import Matrix, Vector

OUT, WANT = os.path.abspath(sys.argv[1]), sys.argv[2:]
FRAMES = 14
R = random.Random(7)
os.makedirs(OUT, exist_ok=True)


def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c) + (1,)


def raw_mat(col, rough=.55, metal=0, emit=0, glass=0, bump=0, img=None, coat=0):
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


# ---- one warm palette: everything is matt clay -----------------------------

RED, CREAM, CLAY, HONEY, PEACH, OLIVE, COCOA, TILE = "#d8432e", "#fff3e4", "#d98a63", "#f0ab45", "#f3bd9c", "#9a9a58", "#4a261a", "#7a3a26"
up = (math.pi / 2, 0, 0)


def mat(col, rough=.5, *_, img=None, **__):
    return raw_mat(col, .75, img=img) if img is not None else raw_mat(col, max(.5, rough))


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


# ---- icons -----------------------------------------------------------------

def slab(m, pts, th, y=0, bevel=.03):
    """A flat outline (x, z) given thickness along y."""
    n = len(pts)
    v = [(x, y - th / 2, z) for x, z in pts] + [(x, y + th / 2, z) for x, z in pts]
    f = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))] + [(i, i + n, (i + 1) % n + n, (i + 1) % n) for i in range(n)]
    return mod_bevel(mesh(m, v, f, smooth=False), bevel, 3)


def sector(m, a0, a1, r0, r1, th, y=0, bevel=.025, n=60):
    a = [a0 + (a1 - a0) * i / n for i in range(n + 1)]
    pts = [(r1 * math.cos(q), r1 * math.sin(q)) for q in a] + ([(r0 * math.cos(q), r0 * math.sin(q)) for q in a[::-1]] if r0 > .01 else [(0, 0)])
    return slab(m, pts, th, y, bevel)


def naira(m, s, x, z, y):
    q = lambda pts: slab(m, [(x + a * s, z + b * s) for a, b in pts], .08, y, .012)
    q([(-.42, -.5), (-.2, -.5), (-.2, .12), (.2, -.5), (.42, -.5), (.42, .5), (.2, .5), (.2, -.12), (-.2, .5), (-.42, .5)])
    for b in (.12, -.12): q([(-.6, b - .055), (.6, b - .055), (.6, b + .055), (-.6, b + .055)])


def cutcoin(pop=.34):
    mid, w = math.radians(38), math.radians(9)          # 18 of 360 degrees: exactly 5%
    a0, a1 = mid + w, mid + 2 * math.pi - w
    sector(mat(HONEY, .25), a0, a1, 0, 1, .34); sector(mat("#f0ab45", .25), a0, a1, .84, 1.0, .46)
    naira(mat(COCOA, .4), .78, -.12, -.02, -.19)
    def wedge():
        sector(mat(RED, .25), mid - w, mid + w, 0, 1, .34, n=8); sector(mat("#d8432e", .25), mid - w, mid + w, .84, 1.0, .46, n=8)
    group(wedge, (pop * math.cos(mid), -.12 * pop, pop * math.sin(mid)))


def qr(x, z, s, y):
    return mesh(mat(CREAM, .6, img=image(125, 125, fake_qr)), [(x - s / 2, y, z - s / 2), (x + s / 2, y, z - s / 2), (x + s / 2, y, z + s / 2), (x - s / 2, y, z + s / 2)], [(0, 1, 2, 3)], uv=[(0, 0), (1, 0), (1, 1), (0, 1)], smooth=False)


def phone():
    box(mat(CLAY), (0, 0, 0), (1.12, .22, 2.0), .1); box(mat(CREAM, .5), (0, -.1, .02), (.94, .06, 1.72), .05)
    qr(0, .3, .82, -.135)
    box(mat(RED), (0, -.15, -.45), (.76, .10, .24), .05); box(mat(COCOA, .4), (0, -.14, -.72), (.5, .02, .05), .01)


def megaphone():
    def f():
        lathe(mat(RED), (0, 0, 0), [(.2, 0), (.24, .05), (.36, .55), (.78, 1.15), (.86, 1.2), (.86, 1.27), (.74, 1.27), (.66, 1.12), (.3, .7), (0, .66)])
        cyl(mat(CREAM), (0, 0, -.17), .27, .42, .05); cyl(mat(HONEY), (0, 0, -.42), .2, .14, .04)
        box(mat(CLAY), (0, -.0, -.2), (.2, .2, .2), .03)
    group(f, (-.45, 0, -.1), 1, (0, math.radians(68), 0))
    box(mat(CLAY), (-.42, 0, -.62), (.24, .22, .66), .07, (0, .25, 0))
    for a in (-32, 0, 32):
        q = math.radians(a + 22); box(mat(HONEY), (.38 + 1.02 * math.cos(q), -.1, .2 + 1.02 * math.sin(q)), (.34, .13, .13), .05, (0, -q, 0))


def receipt():
    n = 9; w = 1.2 / n; pts = [(-.6, 1.0)] + [q for i in range(n) for q in ((-.6 + i * w, -.86), (-.6 + (i + .5) * w, -1.02))] + [(.6, -.86), (.6, 1.0)]
    slab(mat(CREAM, .6), pts, .08, bevel=.01)
    for z, x0, x1, c in ((.74, -.42, .1, COCOA), (.5, -.42, .42, "#e6c8b0"), (.3, -.42, .28, "#e6c8b0")): box(mat(c, .6), ((x0 + x1) / 2, -.05, z), (x1 - x0, .03, .1), .01)
    box(mat(COCOA, .6), (0, -.05, .1), (.84, .03, .035), .005); naira(mat(COCOA, .5), .42, -.22, -.24, -.06)
    def tick():
        cyl(mat(OLIVE), (0, 0, 0), .42, .2, .05, up); slab(mat(CREAM, .4), [(-.24, .0), (-.08, -.2), (.26, .16), (.16, .26), (-.08, .0), (-.15, .09)], .1, -.12, .01)
    group(tick, (.55, -.12, -.52))


def shop():
    box(mat(CLAY), (0, .1, -.42), (1.5, .8, .95), .05); box(mat("#7a3a26", .5), (-.33, -.31, -.5), (.42, .05, .74), .02); box(mat("#ffe3b8", .1), (.32, -.31, -.33), (.58, .05, .42), .02)
    box(mat(CREAM), (0, 0, -.93), (1.75, 1.0, .12), .04)
    n = 5; w = 1.8 / n
    for i in range(n):
        x0 = -.9 + i * w; m = mat(RED if i % 2 == 0 else CREAM)
        v = [(x0, .5, .72), (x0 + w, .5, .72), (x0 + w, -.6, .32), (x0, -.6, .32), (x0, .5, .60), (x0 + w, .5, .60), (x0 + w, -.6, .2), (x0, -.6, .2)]
        mesh(m, v, [(0, 1, 2, 3), (7, 6, 5, 4), (0, 3, 7, 4), (1, 5, 6, 2), (0, 4, 5, 1), (3, 2, 6, 7)], smooth=False)
        slab(m, [(x0, .32), (x0 + w, .32)] + [(x0 + w / 2 + w / 2 * math.cos(math.pi * q / 12), .12 - w / 2 * math.sin(math.pi * q / 12)) for q in range(13)], .1, -.6, .01)
    box(mat(HONEY), (0, .1, .86), (.9, .16, .3), .05)


def stand():
    box(mat(PEACH), (0, 0, .05), (1.3, .12, 1.6), .06, (-.1, 0, 0)); o = qr(0, 0, 1.0, 0); o.location = (0, -.09, .1); o.rotation_euler = (-.1, 0, 0)
    box(mat(COCOA, .4), (0, -.16, .68), (.8, .04, .1), .01, (-.1, 0, 0)); box(mat(CLAY), (0, 0, -.82), (1.5, .6, .16), .05)


def lantern():
    red, gold, n, seg = mat(RED), mat(HONEY), 16, 48
    prof = [(.02, -.62)] + [(.62 * math.cos(math.pi * (i / n - .5)) ** .55 + .06, .62 * math.sin(math.pi * (i / n - .5))) for i in range(1, n)] + [(.02, .62)]
    v = [(q * (1 + .045 * math.cos(32 * math.pi * i / seg)) * math.cos(2 * math.pi * i / seg), q * (1 + .045 * math.cos(32 * math.pi * i / seg)) * math.sin(2 * math.pi * i / seg), z) for q, z in prof for i in range(seg)]
    mesh(red, v, [(j * seg + i, j * seg + (i + 1) % seg, (j + 1) * seg + (i + 1) % seg, (j + 1) * seg + i) for j in range(len(prof) - 1) for i in range(seg)], sub=1)
    for z in (-.62, .62): cyl(gold, (0, 0, z), .27, .14, .03)
    tube(gold, [(0, 0, .68), (0, 0, .98)], .025); tube(red, [(0, 0, -.68), (0, 0, -1.12)], .05); ball(gold, (0, 0, -.8), .08)


def hongbao():
    """A red envelope with a naira seal."""
    box(mat(RED), (0, 0, 0), (1.3, .2, 1.86), .08)
    slab(mat("#c23626"), [(-.63, .90), (.63, .90)] + [(.63 * math.cos(math.pi * q / 24), .42 - .42 * math.sin(math.pi * q / 24)) for q in range(25)], .07, -.12, .015)
    cyl(mat(HONEY), (0, -.19, .02), .3, .09, .025, up); naira(mat("#a3321f"), .3, 0, .02, -.215)


def gate():
    """A garden wall with a round moon gate and a tiled roof."""
    r, hw, h0, h1, n, v, f = 1.2, 1.85, -2.25, 1.72, 96, [], []
    for i in range(n):
        c, s = math.cos(2 * math.pi * i / n), math.sin(2 * math.pi * i / n)
        k = min(hw / abs(c) if abs(c) > 1e-6 else 9, h1 / s if s > 1e-6 else 9, h0 / s if s < -1e-6 else 9)
        for y in (-.2, .2): v += [(r * c, y, r * s), (k * c, y, k * s)]
        a, b = i * 4, (i + 1) % n * 4
        f += [(a, a + 1, b + 1, b), (a + 2, b + 2, b + 3, a + 3), (a, b, b + 2, a + 2), (a + 1, a + 3, b + 3, b + 1)]
    mesh(mat(CREAM), v, f, smooth=False)
    bpy.ops.mesh.primitive_torus_add(major_radius=r + .03, minor_radius=.09, location=(0, -.2, 0), rotation=up, major_segments=96); put(bpy.context.object, mat(RED))
    box(mat(TILE), (0, 0, h1 + .1), (hw * 2 + .35, .75, .14), .04); box(mat(TILE), (0, 0, h1 + .36), (hw * 2 + .4, .16, .18), .05)
    for i in range(14): cyl(mat("#93462d"), (-hw - .05 + i * (2 * hw + .1) / 13, 0, h1 + .2), .12, .9, .02, up)


# ---- the market ------------------------------------------------------------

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
    greens = [mat(c, .55) for c in ("#8b9152", "#9ba05c", "#aaab69")]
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


def lit_shop():
    shop()
    for x in (-.78, 0, .78): group(lantern, (x, -.72, -.26), .17)


def path(keys, step=40):
    """A smooth line through the points."""
    out = []
    for a, b, c, d in zip([keys[0]] + keys, keys, keys[1:], keys[2:] + [keys[-1]]):
        for i in range(step):
            u = i / step
            out.append(.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u ** 3))
    return out


def market(t):
    """Coins roll from a Lagos shop, through a moon gate, into a red envelope. t runs 0 to 1 and loops."""
    base, wood, rail = mat("#f9dcc2"), mat(TILE), mat(RED)
    box(base, (0, 0, -.35), (13, 9, .7), .18)
    group(lit_shop, (-4.0, 1.5, 1.98), 2.0, (0, 0, .25))
    for x, y in ((-.95, 0), (3.95, .55)):
        group(lantern, (x, y - .35, 2.75), .36); tube(wood, [(x, y, 0), (x, y, 3.2), (x, y - .1, 3.35), (x, y - .35, 3.35), (x, y - .35, 3.1)], .05)
    group(gate, (1.62, .25, 2.2), 1, (0, 0, -.1)); house(4.4, 3.0, 2.4, 1.6, 1.4, "#eeb08a", "#a9502f")
    palm(-1.2, 3.2, 3.6, .3); palm(5.9, 1.2, 3.0, -.25); palm(-6.0, -1.9, 2.4, .2)
    group(tote, (-5.0, -2.9, .04), .896, (0, 0, .3)); group(zobo, (-3.9, -3.4, .05), 1.085); group(jollof, (-2.5, -3.5, -.026), .972)
    group(person, (-2.2, -.7, 0), .95, (0, 0, .5)); group(person, (5.1, -3.0, 0), 1.05, (0, 0, -.5))
    group(hongbao, (3.35, -3.1, .93), 1.0, (-.12, 0, .12))

    line = path([Vector(p) for p in ((-4.4, .6, 2.5), (-3.0, -.4, 2.45), (-1.0, -1.9, 2.2), (1.0, -1.4, 2.1), (1.6, .3, 1.9), (3.2, 1.0, 1.75), (4.5, -.1, 1.7), (3.9, -1.7, 1.75), (3.35, -3.0, 1.75))])
    last, dist = len(line) - 1, [0]
    for a, b in zip(line, line[1:]): dist.append(dist[-1] + (b - a).length)
    along = lambda i, by: (line[min(i + by, last)] - line[max(i - by, 0)]).normalized()
    for side in (-.17, .17): tube(rail, [line[i] + Vector((-along(i, 1).y, along(i, 1).x, 0)) * side for i in range(0, len(line), 4)], .05)
    for i in range(20, len(line) - 30, 42):
        p = line[i]; cyl(rail, (p.x, p.y, p.z / 2 - .03), .07, p.z, .01); box(rail, (p.x, p.y, p.z - .04), (.42, .42, .06), .01)

    coins, r = 5, .54
    gold, dark = raw_mat("#ffc400", .2, .35, coat=1), raw_mat("#7a3d00", .4)
    def coin():
        cyl(gold, (0, 0, 0), r, .2, .03, up, 64)
        bpy.ops.mesh.primitive_torus_add(major_radius=r * .82, minor_radius=.035, location=(0, -.1, 0), rotation=up, major_segments=64); put(bpy.context.object, gold)
        naira(dark, .5, 0, 0, -.10); naira(dark, .5, 0, 0, .10)
    gap = dist[-1] / coins
    turns = max(1, round(gap / (2 * math.pi * r)))
    for k in range(coins):
        s = (k + t) * gap
        i = min(max(min(range(len(dist)), key=lambda j: abs(dist[j] - s)), 1), last - 1)
        p = line[i] + (line[i + 1] - line[i]) * max(-1, min(1, (s - dist[i]) / max(1e-6, dist[i + 1] - dist[i])))
        e = group(coin, p + Vector((0, 0, r + .02))); d = along(i, 1)
        e.rotation_mode = "QUATERNION"
        e.rotation_quaternion = (Matrix.Rotation(math.atan2(d.y, d.x), 3, "Z") @ Matrix.Rotation(t * 2 * math.pi * turns, 3, "Y")).to_quaternion()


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


def world(col, strength):
    w = bpy.data.worlds.new("w"); bpy.context.scene.world = w; w.use_nodes = True
    bg = w.node_tree.nodes["Background"]; bg.inputs[0].default_value, bg.inputs[1].default_value = lin(col), strength


def shoot(name, w, h, samples, bounces=5):
    s = bpy.context.scene
    s.render.engine = "CYCLES"; s.cycles.samples = samples; s.cycles.use_denoising = True; s.cycles.max_bounces = bounces; s.cycles.caustics_reflective = False
    s.render.film_transparent = True; s.render.resolution_x, s.render.resolution_y = w, h
    s.view_settings.view_transform = "Standard"
    s.render.image_settings.file_format = "PNG"; s.render.filepath = os.path.join(OUT, name + ".png")
    bpy.ops.render.render(write_still=True)


# Each icon: how far it turns, and what centres and sizes it.
ICONS = {"cutcoin": (-.32, 0, 1), "phone": (.42, 0, 1), "megaphone": (-.55, 0, 1), "receipt": (-.3, 0, 1), "stand": (.4, 0, 1), "lantern": (0, 0, 1), "hongbao": (.35, 0, 1),
         "tote": (.25, -.85, 1.12), "zobo": (0, -1.0, 1.55), "jollof": (0, -.62, 1.35), "charger": (-.2, -.75, 1.35)}

for name in WANT or ["market", *ICONS]:
    if name == "market":
        for i in range(FRAMES):
            R.seed(7); clear(); market(i / FRAMES); world("#ffe9d2", .62)
            light("SUN", (-8, -6, 8.5), (0, 0, 0), 2.5, "#ffe2bd", .12)
            c = camera((-9.5, -17, 13.5), (0, -.1, .75), 50); c.type = "ORTHO"; c.ortho_scale = 16.6
            shoot(f"market{i:02d}", 1280, 900, 20, 3)
        continue
    turn, z, scale = ICONS[name]
    R.seed(7); clear()
    group(lambda: group(globals()[name], (-.3 if name == "charger" else 0, 0, z), scale), rot=(0, 0, turn)); world("#ffeedd", .65)
    light("SUN", (-5, -6, 8), (0, 0, 0), 2.2, "#ffe6c8", .15)
    camera((0, -7, 2.2), (0, 0, 0), 78)
    shoot(name, 480, 480, 56)
