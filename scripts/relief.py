"""Bake shaded relief, woodland texture, contours and paths in the same grid as the DEM."""
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.ndimage import gaussian_filter, zoom

SIZE = 4096
PIXELS = SIZE / 4800
URBAN, FOREST, MEADOW, PARK, WATER, PITCH = range(6)


def layers(features):
    land = Image.new('L', (SIZE, SIZE), URBAN)
    draw = ImageDraw.Draw(land)
    areas = {kind: [] for kind in range(6)}
    roads, buildings = [], []
    for tags, line in features:
        if len(line) < 2:
            continue
        pts = [((x + 2400) * PIXELS, (z + 2400) * PIXELS) for x, z in line]
        natural = tags.get('natural')
        usage = tags.get('landuse')
        leisure = tags.get('leisure')
        if 'highway' in tags and tags.get('tunnel') != 'yes':
            roads.append((tags['highway'], pts))
        if pts[0] != pts[-1] or len(pts) < 4:
            continue
        if natural == 'wood' or usage == 'forest':
            areas[FOREST].append(pts)
        elif natural == 'grassland' or usage in ('grass', 'farmland', 'meadow', 'greenfield'):
            areas[MEADOW].append(pts)
        elif leisure in ('park', 'garden', 'golf_course'):
            areas[PARK].append(pts)
        elif natural == 'water':
            areas[WATER].append(pts)
        elif leisure == 'pitch':
            areas[PITCH].append(pts)
        elif 'building' in tags:
            buildings.append(pts)

    for kind in [PARK, MEADOW, FOREST, PITCH, WATER]:
        for pts in areas[kind]:
            draw.polygon(pts, fill=kind)
    return land, roads, buildings


def field(size, seed, order=1):
    samples = seed.normal(size=(size, size)).astype('float32')
    return zoom(samples, SIZE / size, order=order)


def relief(land, heights):
    seed = np.random.default_rng(21)
    h = zoom(heights, SIZE / len(heights), order=3)
    # Lighting from the northeast in world coordinates, across the ridge.
    dz, dx = np.gradient(h, 1 / PIXELS)
    slope = np.hypot(dz, dx)
    light = (dz * 1.3 - dx * 0.86 + 0.78) / np.sqrt(1 + 3.1 * slope**2) - 0.69
    ridge = zoom(heights - gaussian_filter(heights, 6), SIZE / len(heights), order=3)
    light += np.clip(ridge * .022, -.24, .24)
    # Fine woodland texture is illustrative, independent of the height used by the route.
    crowns = field(980, seed, 3)
    leaves = field(2024, seed)
    canopy = field(120, seed, 3) * .34 + field(380, seed) * .37
    canopy += crowns * .22 + leaves * .14 + .28 * (crowns - np.roll(crowns, 2, axis=1))
    cover = np.asarray(land)
    woods = cover == FOREST
    # Approximate one-pixel line width even on hillsides. Stronger every fifty metres.
    band = np.abs((h + 5) % 10 - 5)
    stroke = np.clip(1.0 - band / np.maximum(.04, 1.8 * slope), 0, 1)
    index = np.abs((h + 25) % 50 - 25) < 4
    contour = stroke * np.where(index, 0.56, 0.32).astype('float32') * woods
    colours = np.array([[231, 231, 218], [136, 180, 119], [194, 208, 143],
                        [173, 202, 143], [109, 184, 199], [166, 196, 162]], dtype='float32')
    result = np.empty((SIZE, SIZE, 3), dtype='uint8')
    local_light = np.clip(light * 1.19, -.98, .84)
    for ch in range(3):
        urban = colours[:, ch][cover] + local_light * 19
        green = colours[FOREST, ch] + local_light * [88, 73, 44][ch]
        green += canopy * [25, 22, 16][ch] + (h - 115) * [.15, .09, .01][ch]
        green -= contour * [94, 105, 55][ch]
        result[:, :, ch] = np.clip(np.where(woods, green, urban), 0, 255)
    return Image.fromarray(result)


def canopy(land, roads, track, transform, vegetation, mask, output):
    clear = land.copy()
    brush = ImageDraw.Draw(clear)
    for _, pts in roads:
        brush.line(pts, fill=URBAN, width=10)
    brush.line([((x + 2400) * PIXELS, (z + 2400) * PIXELS) for x, z, _ in track],
               fill=URBAN, width=12)
    seed = np.random.default_rng(50)
    groups = seed.uniform([-1050, -1550], [850, 1350], (4100, 1, 2))
    centres = (groups + seed.normal(0, 15, (len(groups), 7, 2))).reshape(-1, 2)
    u, v = ((centres + 2400) * PIXELS).astype(int).T
    centres = centres[np.asarray(clear)[v, u] == FOREST]
    px, py = ((centres - transform[2]) @ np.linalg.inv(transform[:2])).astype(int).T
    density = np.full(len(px), .34)
    inside = (px >= 0) & (px < 750) & (py >= 0) & (py < 1500)
    x, y = px[inside], py[inside]
    density[inside] = np.where(mask[y, x] > 128, .17 + .84 * vegetation[y, x], .34)
    trees = centres[seed.random(len(centres)) < density]
    sizes = seed.uniform(6, 15, len(trees))
    species = seed.integers(0, 10, len(trees))
    values = np.column_stack((trees * 10, sizes * 10, species))
    values.round().astype('<i2').tofile(output / 'trees.bin')
    shadow = Image.new('L', land.size)
    brush = ImageDraw.Draw(shadow)
    for (x, z), size in zip(trees, sizes):
        a, b = (x + 2400) * PIXELS, (z + 2400) * PIXELS
        brush.line((a, b, a - size * .36, b + size * .50), fill=125, width=round(size * .65))
    return shadow.filter(ImageFilter.GaussianBlur(1.9))


def paint(features, heights, output, track, transform, vegetation, mask):
    land, roads, buildings = layers(features)
    base = relief(land, heights)
    base.paste((21, 61, 46), mask=canopy(land, roads, track, transform, vegetation, mask, output))
    draw = ImageDraw.Draw(base, 'RGBA')
    widths = {'primary': 19, 'secondary': 16, 'tertiary': 12, 'residential': 8,
              'footway': 2, 'cycleway': 3, 'steps': 2, 'path': 3, 'track': 4}
    trails = Image.new('L', (SIZE * 3, SIZE * 3))
    brush = ImageDraw.Draw(trails)
    for casing in (True, False):
        for kind, pts in roads:
            width = round(widths.get(kind, 6) * PIXELS)
            if kind in ('path', 'steps', 'track'):
                brush.line([(x * 3, z * 3) for x, z in pts], fill=255,
                           width=width * 3 + (5 if casing else 0), joint='curve')
                continue
            colour = (130, 134, 111, 50) if casing else (255, 253, 241, 235)
            draw.line(pts, fill=colour, width=width + (2 if casing else 0), joint='curve')
        alpha = trails.resize(base.size, Image.Resampling.LANCZOS)
        base.paste((71, 76, 45) if casing else (255, 234, 177),
                   mask=alpha.point(lambda v: v * (.6 if casing else .92)))
        trails.paste(0, (0, 0, *trails.size))

    shadow = Image.new('L', base.size)
    brush = ImageDraw.Draw(shadow)
    for pts in buildings:
        brush.polygon([(x-4, z+5) for x, z in pts], fill=100)
    base.paste((77, 91, 86), mask=shadow.filter(ImageFilter.GaussianBlur(3)))
    for pts in buildings:
        draw.polygon([(x-1, z+2) for x, z in pts], fill='#a4afa6')
        draw.polygon(pts, fill='#f8f6eb', outline='#cbd0be')
    base.save(output / 'terrain.webp', quality=88, method=4)
