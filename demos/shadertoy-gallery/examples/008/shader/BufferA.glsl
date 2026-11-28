#version 330 core

uniform vec3 iResolution;
uniform float iTime;
uniform float uSunElevation;
uniform bool uTraffic;
uniform bool uPedestrians;
uniform bool uCameraDrift;
out vec4 outColor;

const float FAR = 440.0;
const float ROAD_EDGE = 10.55;
const float LANE_WIDTH = 3.35;
const float TRACK_CENTER = 0.5 * LANE_WIDTH;
const float RAIL_GAUGE = 1.44;
const float CURB_HEIGHT = 0.17;
const float LOT = 18.0;
const float BLOCK = 4.0 * LOT;
const float CROSS_STREET_Z = 0.5 * BLOCK;
const float CROSS_STREET_HALF_WIDTH = 4.0;
const float BRIDGE_Z = CROSS_STREET_Z;
const float BRIDGE_APPROACH_X = ROAD_EDGE + 2.28;
const float BRIDGE_APPROACH_WIDTH = 0.77;
const float BRIDGE_HALF_SPAN = BRIDGE_APPROACH_X + BRIDGE_APPROACH_WIDTH;
const float BRIDGE_CORNER_Z = CROSS_STREET_HALF_WIDTH + 1.44;
const float BRIDGE_LANDING_END = BRIDGE_CORNER_Z + 0.82;
const float BRIDGE_CLEARANCE = 7.4;
const float TAU = 6.28318531;
const float UPHILL_START = -4.0;
const float UPHILL_FULL = 35.0;
const float CREST_START = 117.0;
const float CREST_END = 162.0;

const int SKY = 0;
const int GROUND = 1;
const int PAVEMENT = 2;
const int TOWER = 3;
const int PODIUM = 4;
const int ROOF = 5;
const int PAINT = 6;
const int CAR_GLASS = 7;
const int TYRE = 8;
const int COAT = 9;
const int TROUSERS = 10;
const int SKIN = 11;
const int SHOE = 12;
const int HAIR = 13;
const int POLE = 14;
const int LAMP = 15;
const int LEAVES = 16;
const int BARK = 17;
const int BRIDGE_STEEL = 18;
const int BRIDGE_DECK = 19;
const int TRAM = 20;
const int TRAM_ROOF = 21;
const int PLANTER = 22;
const int SHOP_SIGN = 23;

struct Ray
{
    vec3 origin;
    vec3 direction;
    vec3 inverseDirection;
};

struct Hit
{
    float distance;
    vec3 normal;
    vec3 local;
    int material;
    vec4 info;
};

float hash(float value)
{
    value = fract(value * 0.1031);
    value *= value + 33.33;
    return fract(value * (value + value));
}

float hash2(vec2 value)
{
    vec3 p = fract(value.xyx * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}

float noise2(vec2 p)
{
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash2(cell), hash2(cell + vec2(1, 0)), f.x),
               mix(hash2(cell + vec2(0, 1)), hash2(cell + vec2(1, 1)), f.x), f.y);
}

vec3 inverseDirection(vec3 direction)
{
    return mix(vec3(-1), vec3(1), greaterThanEqual(direction, vec3(0)))
           / max(abs(direction), vec3(0.00001));
}

vec2 slab(float origin, float inverseRay, float lower, float upper)
{
    vec2 range = (vec2(lower, upper) - origin) * inverseRay;
    return vec2(min(range.x, range.y), max(range.x, range.y));
}

float easeGrade(float z, float start, float end)
{
    float t = clamp(z - start, 0.0, end - start);
    return 0.5 * t * t / (end - start) + max(z - end, 0.0);
}

float cityHeight(float z)
{
    return 0.062 * (z + 16.0) + 0.104 * easeGrade(z, UPHILL_START, UPHILL_FULL)
         - 0.166 * easeGrade(z, CREST_START, CREST_END);
}

float cityGrade(float z)
{
    return 0.062 + 0.104 * clamp((z - UPHILL_START) / (UPHILL_FULL - UPHILL_START), 0.0, 1.0)
         - 0.166 * clamp((z - CREST_START) / (CREST_END - CREST_START), 0.0, 1.0);
}

// Restrict each trace to its roadside strip and its conservative world-space height.
vec2 strip(Ray ray, float lowerX, float upperX, float bottom, float top, float limit)
{
    vec2 x = slab(ray.origin.x, ray.inverseDirection.x, lowerX, upperX);
    vec2 y = slab(ray.origin.y, ray.inverseDirection.y, bottom, top);
    return vec2(max(0.0, max(x.x, y.x)), min(limit, min(x.y, y.y)));
}

bool aboveObjectBand(Ray ray, vec2 span, float height)
{
    vec3 start = ray.origin + span.x * ray.direction;
    vec3 end = ray.origin + span.y * ray.direction;
    return min(start.y, end.y) > cityHeight(end.z) + height;
}

void recordHit(inout Hit hit, float t, vec3 normal, vec3 local, int material, vec4 info)
{
    if (t > 0.001 && t < hit.distance)
        hit = Hit(t, normal, local, material, info);
}

void box(Ray ray, vec3 center, vec3 radius, int material, vec4 info, inout Hit hit)
{
    vec3 origin = ray.origin - center;
    vec3 a = (-radius - origin) * ray.inverseDirection;
    vec3 b = ( radius - origin) * ray.inverseDirection;
    vec3 near = min(a, b);
    vec3 far = max(a, b);
    float enter = max(max(near.x, near.y), near.z);
    float leave = min(min(far.x, far.y), far.z);
    if (leave < max(enter, 0.001) || enter >= hit.distance)
        return;

    // Dynamic geometry is outside the camera path. Use the exit face if the ray starts inside.
    bool entering = enter > 0.001;
    vec3 faces = entering ? near : -far;
    vec3 axis = faces.x >= max(faces.y, faces.z) ? vec3(1, 0, 0)
              : faces.y >= faces.z ? vec3(0, 1, 0) : vec3(0, 0, 1);
    float t = entering ? enter : leave;
    vec3 normal = (entering ? -axis : axis) * sign(ray.inverseDirection);
    recordHit(hit, t, normal, origin + t * ray.direction, material, info);
}

void ellipsoid(Ray ray, vec3 center, vec3 radius, int material, vec4 info, inout Hit hit)
{
    vec3 origin = (ray.origin - center) / radius;
    vec3 direction = ray.direction / radius;
    float a = dot(direction, direction);
    float b = dot(origin, direction);
    float c = dot(origin, origin) - 1.0;
    float discriminant = b * b - a * c;
    if (discriminant < 0.0)
        return;
    float t = (-b - sqrt(discriminant)) / a;
    vec3 local = origin + t * direction;
    recordHit(hit, t, normalize(local / radius), local, material, info);
}

void capsule(Ray ray, vec3 start, vec3 end, float radius, int material, vec4 info, inout Hit hit)
{
    vec3 axis = end - start;
    vec3 origin = ray.origin - start;
    float lengthSquared = dot(axis, axis);
    float alongRay = dot(axis, ray.direction) / lengthSquared;
    float alongOrigin = dot(axis, origin) / lengthSquared;
    vec3 direction = ray.direction - axis * alongRay;
    vec3 radial = origin - axis * alongOrigin;
    float a = dot(direction, direction);
    float b = dot(radial, direction);
    float c = dot(radial, radial) - radius * radius;
    float discriminant = b * b - a * c;
    if (a > 0.00001 && discriminant >= 0.0)
    {
        float t = (-b - sqrt(discriminant)) / a;
        float along = alongOrigin + t * alongRay;
        if (along >= 0.0 && along <= 1.0)
        {
            vec3 local = radial + t * direction;
            recordHit(hit, t, normalize(local), local, material, info);
            return;
        }
        ellipsoid(ray, along < 0.0 ? start : end, vec3(radius), material, info, hit);
    }
    else if (a <= 0.00001)
    {
        ellipsoid(ray, start, vec3(radius), material, info, hit);
        ellipsoid(ray, end, vec3(radius), material, info, hit);
    }
}

float crossStreetDistance(float z)
{
    return abs(mod(z - CROSS_STREET_Z + 0.5 * BLOCK, BLOCK) - 0.5 * BLOCK);
}

float sidewalkHeight(float z)
{
    return crossStreetDistance(z) >= CROSS_STREET_HALF_WIDTH ? CURB_HEIGHT : 0.0;
}

float bridgeStairRun(float side)
{
    return side > 0.0 ? 16.9 : 8.7;
}

float bridgeStairFoot(float side)
{
    return BRIDGE_Z - side * (BRIDGE_LANDING_END + bridgeStairRun(side));
}

float bridgeApproachDistance(float z, float side)
{
    float alongStairs = -side * (z - BRIDGE_Z);
    return max(-BRIDGE_LANDING_END - alongStairs, alongStairs - BRIDGE_LANDING_END - bridgeStairRun(side));
}

// In each road section, height is linear or quadratic in world z. Use the
// first descending root so a ray grazing the crest still hits the near slope.
float traceGrade(Ray ray, float offset, float limit)
{
    float z = ray.origin.z;
    float farZ = z + limit * ray.direction.z;
    float verticalRate = ray.direction.y / ray.direction.z;
    float edges[5] = float[](UPHILL_START, UPHILL_FULL, CREST_START, CREST_END, farZ);
    float curvature[5] = float[](0.0, 0.104 / (UPHILL_FULL - UPHILL_START), 0.0,
                                -0.166 / (CREST_END - CREST_START), 0.0);
    float delta = ray.origin.y - cityHeight(z) - offset;
    for (int section = 0; section < 5; ++section)
    {
        float endZ = min(edges[section], farZ);
        float span = endZ - z;
        if (span <= 0.0)
            continue;
        float rate = verticalRate - cityGrade(z);
        float discriminant = rate * rate + 2.0 * curvature[section] * delta;
        if (discriminant >= 0.0)
        {
            float divisor = -rate + sqrt(discriminant);
            if (divisor > 0.000001)
            {
                float root = 2.0 * delta / divisor;
                if (root >= 0.0 && root <= span)
                    return (z + root - ray.origin.z) / ray.direction.z;
            }
        }
        delta += span * (rate - 0.5 * curvature[section] * span);
        z = endZ;
    }
    return limit;
}

vec3 roadNormal(float z)
{
    return normalize(vec3(0, 1, -cityGrade(z)));
}

void traceGround(Ray ray, inout Hit hit)
{
    float road = traceGrade(ray, 0.0, hit.distance);
    vec3 street = ray.origin + road * ray.direction;
    recordHit(hit, road, roadNormal(street.z), street, GROUND, vec4(0));
    float walk = traceGrade(ray, CURB_HEIGHT, hit.distance);
    vec3 p = ray.origin + walk * ray.direction;
    if (abs(p.x) >= ROAD_EDGE && crossStreetDistance(p.z) >= CROSS_STREET_HALF_WIDTH)
        recordHit(hit, walk, roadNormal(p.z), p, PAVEMENT, vec4(0));

    float side = sign(ray.direction.x);
    float curb = (side * ROAD_EDGE - ray.origin.x) * ray.inverseDirection.x;
    if (curb >= hit.distance || side == 0.0)
        return;
    p = ray.origin + curb * ray.direction;
    float aboveGround = p.y - cityHeight(p.z);
    if (aboveGround >= 0.0 && aboveGround <= CURB_HEIGHT && crossStreetDistance(p.z) >= CROSS_STREET_HALF_WIDTH)
        recordHit(hit, curb, vec3(-side, 0, 0), p, PAVEMENT, vec4(0));

    // The end of each sidewalk block is visible from the preceding intersection.
    float curbZ = CROSS_STREET_Z + CROSS_STREET_HALF_WIDTH;
    float crossEnd = (floor((p.z - curbZ) / BLOCK) + 1.0) * BLOCK + curbZ;
    float t = (crossEnd - ray.origin.z) * ray.inverseDirection.z;
    if (t < hit.distance)
    {
        p = ray.origin + t * ray.direction;
        aboveGround = p.y - cityHeight(p.z);
        if (aboveGround >= 0.0 && aboveGround <= CURB_HEIGHT)
            recordHit(hit, t, vec3(0, 0, -1), p, PAVEMENT, vec4(0));
    }
}

void traceRoofDetails(Ray ray, vec3 roof, vec2 size, vec4 info, inout Hit hit)
{
    float parapet = 0.19;
    for (int edge = 0; edge < 2; ++edge)
    {
        float face = edge == 0 ? -1.0 : 1.0;
        box(ray, roof + vec3(face * (size.x - 0.13), parapet, 0),
            vec3(0.14, parapet, size.y), ROOF, info, hit);
        box(ray, roof + vec3(0, parapet, face * (size.y - 0.13)),
            vec3(size.x, parapet, 0.14), ROOF, info, hit);
    }
    float seed = hash(info.x + 18.2);
    vec3 plant = roof + vec3((seed - 0.5) * size.x * 1.30, 0.37, -0.80 * size.y);
    box(ray, plant, vec3(1.17, 0.37, 0.76), ROOF, info, hit);
    box(ray, plant + vec3(0.0, 0.40, 0.0), vec3(1.03, 0.047, 0.66), POLE, vec4(0), hit);
    box(ray, roof + vec3(0.78 * size.x, 0.19, 0.34 * size.y),
        vec3(0.53, 0.19, 0.43), ROOF, info, hit);
}

void traceFireEscape(Ray ray, vec3 anchor, float side, float rise, inout Hit hit)
{
    vec4 info = vec4(0);
    float x = anchor.x - side * 0.57;
    for (int level = 1; level <= 5; ++level)
    {
        float y = 2.05 + float(level) * 2.48;
        if (y + 0.78 > rise)
            break;
        vec3 landing = vec3(x, anchor.y + y, anchor.z);
        box(ray, landing, vec3(0.55, 0.065, 1.21), BRIDGE_STEEL, info, hit);
        float edgeX = x - side * 0.54;
        box(ray, vec3(edgeX, landing.y + 0.72, landing.z), vec3(0.045, 0.038, 1.21),
            BRIDGE_STEEL, info, hit);
        for (int post = -1; post <= 1; ++post)
        {
            box(ray, vec3(edgeX, landing.y + 0.36, landing.z + float(post) * 1.17),
                vec3(0.037, 0.36, 0.037), BRIDGE_STEEL, info, hit);
        }
        float run = level % 2 == 0 ? 1.0 : -1.0;
        vec3 stairTop = landing + vec3(-side * 0.1, 0.0, run * 0.91);
        vec3 stairBottom = stairTop + vec3(0.0, -2.48, -run * 1.78);
        capsule(ray, stairTop, stairBottom, 0.081, BRIDGE_STEEL, info, hit);
        capsule(ray, stairTop + vec3(-side * 0.37, 0.70, 0), stairBottom + vec3(-side * 0.37, 0.70, 0),
                0.045, BRIDGE_STEEL, info, hit);
    }
}

void traceBuildings(Ray ray, bool primaryVolumesOnly, inout Hit hit)
{
    float side = ray.direction.x < 0.0 ? -1.0 : 1.0;
    float nearestFront = ROAD_EDGE + 1.85;
    float farthestWall = 52.0;
    vec2 span = strip(ray, min(side * nearestFront, side * farthestWall),
                      max(side * nearestFront, side * farthestWall), -3.5, 89.0, hit.distance);
    if (span.x >= span.y)
        return;

    float first = floor((ray.origin.z + span.x * ray.direction.z) / LOT);
    for (int stepIndex = 0; stepIndex < 26; ++stepIndex)
    {
        float cell = first + float(stepIndex);
        float start = (cell * LOT - ray.origin.z) * ray.inverseDirection.z;
        if (start > min(span.y, hit.distance))
            break;

        float id = cell + (side > 0.0 ? 61.0 : -47.0);
        float shape = hash(id + 4.3);
        float width = mix(7.0, 11.0, hash(id + 38.0));
        float front = ROAD_EDGE + 3.25 + 2.35 * hash(id + 10.2);
        float row = mod(cell, 4.0);
        float offset = row == 1.0 ? -1.5 : row == 2.0 ? 1.5 : 0.0;
        float depth = row == 1.0 || row == 2.0 ? 6.0 : 7.45;
        float centerZ = (cell + 0.5) * LOT + offset;
        // Keep the corner landings and the stair flights clear of the street walls.
        bool bridgeApproach = bridgeApproachDistance(centerZ, side) < depth;
        if (bridgeApproach)
            front = max(front, ROAD_EDGE + 4.00);
        float base = cityHeight(centerZ);
        float foundation = 1.6;
        float rise = mix(8.5, 35.0, pow(hash(id + 5.9), 0.76));
        // Lower corner buildings reveal their roofs below the elevated entrance.
        if (cell == -1.0)
            rise = side < 0.0 ? 10.0 : 11.4;
        if (cell == 0.0)
            rise = side < 0.0 ? 12.7 : 14.6;
        if (cell == 1.0)
            rise = side < 0.0 ? 16.0 : 18.0;
        if (cell == 2.0)
            rise = side < 0.0 ? 18.8 : 20.7;
        float style = floor(4.0 * hash(id + 8.4));
        if (cell == 0.0)
            style = side < 0.0 ? 1.0 : 2.0;
        if (cell == 1.0)
            style = 2.0;
        if (cell == 2.0)
            style = side < 0.0 ? 2.0 : 1.0;
        vec3 center = vec3(side * (front + width), base + 0.5 * (rise - foundation), centerZ);
        vec4 info = vec4(id, style, 0.5 * (rise + foundation), base);
        box(ray, center, vec3(width, info.z, depth - 0.68), TOWER, info, hit);
        box(ray, vec3(center.x - side * 0.30, base + 0.80, centerZ),
            vec3(width + 0.31, 2.40, depth), PODIUM, info, hit);

        if (primaryVolumesOnly)
        {
            if (hit.material != SKY)
                return;
            continue;
        }
        if (shape < 0.72)
        {
            float crown = mix(0.32, 4.4, shape * shape / 0.52);
            box(ray, vec3(center.x + side * 1.2, base + rise + crown * 0.5, centerZ + 0.12),
                vec3(width * 0.71, crown * 0.5, depth * 0.65), TOWER,
                vec4(id + 13.0, style, crown * 0.5, base + rise), hit);
            if (shape > 0.54)
            {
                box(ray, vec3(center.x, base + rise + crown + 1.08, centerZ + 0.12),
                    vec3(0.074, 1.09, 0.074), POLE, vec4(0), hit);
                box(ray, vec3(center.x, base + rise + crown + 2.19, centerZ + 0.12),
                    vec3(0.11, 0.07, 0.11), LAMP, vec4(1, 0, 0, 0), hit);
            }
        }
        else
        {
            box(ray, vec3(center.x, base + rise + 0.10, centerZ),
                vec3(width + 0.22, 0.25, depth - 0.46), ROOF, info, hit);
        }
        if (centerZ < ray.origin.z + 115.0 && ray.direction.y < 0.1)
            traceRoofDetails(ray, vec3(center.x, base + rise + (shape < 0.72 ? 0.0 : 0.35), centerZ),
                             vec2(width, depth - 0.68), info, hit);
        if (style == 2.0 && cell >= -1.0 && cell <= 3.0 && !bridgeApproach)
            traceFireEscape(ray, vec3(side * front, base, centerZ - 1.05), side, rise, hit);
        if ((cell == 0.0 && side < 0.0) || (cell == 1.0 && side > 0.0))
        {
            float signZ = centerZ - 3.4;
            float signX = side * (front - (bridgeApproach ? 0.15 : 0.70));
            vec3 signCenter = vec3(signX, base + (side < 0.0 ? 6.6 : 8.6), signZ);
            box(ray, signCenter, vec3(0.71, 0.63, 0.083), BRIDGE_STEEL, vec4(0), hit);
            box(ray, signCenter - vec3(0, 0, 0.087), vec3(0.665, 0.584, 0.008),
                SHOP_SIGN, vec4(side, 0, 0, 0), hit);
        }

        // Office towers behind the street wall remain visible above the lower rooftops.
        float backRise = mix(30.0, 62.0, hash(id + 9.6));
        float backSetback = mix(33.7, 39.0, hash(id + 30.8));
        float backWidth = mix(5.6, 8.1, hash(id + 2.1));
        box(ray, vec3(side * backSetback, base + 0.5 * (backRise - foundation), centerZ + 1.0),
            vec3(backWidth, 0.5 * (backRise + foundation), depth - 1.6), TOWER,
            vec4(id + 9.0, mod(style + 2.0, 4.0), 0.5 * (backRise + foundation), base), hit);
        box(ray, vec3(side * (backSetback + 0.55), base + backRise + 0.97, centerZ + 1.1),
            vec3(backWidth * 0.55, 0.98, depth * 0.54), ROOF, info, hit);
    }
}

float bridgeArchHeight(float x)
{
    float section = x / BRIDGE_APPROACH_X;
    return 1.12 + 4.6 * (1.0 - section * section);
}

float bridgeDeckHeight()
{
    return cityHeight(BRIDGE_Z) + BRIDGE_CLEARANCE;
}

void traceBridge(Ray ray, inout Hit hit)
{
    float t = (BRIDGE_Z - ray.origin.z) * ray.inverseDirection.z;
    float tMargin = 1.80 * ray.inverseDirection.z;
    if (t - tMargin >= hit.distance || t + tMargin <= 0.0)
        return;

    vec3 center = ray.origin + t * ray.direction;
    float deck = bridgeDeckHeight();
    if (abs(center.x) > BRIDGE_HALF_SPAN + abs(ray.direction.x) * tMargin ||
        center.y < deck - 0.74 - abs(ray.direction.y) * tMargin ||
        center.y > deck + 5.85 + abs(ray.direction.y) * tMargin)
        return;

    vec4 info = vec4(0);
    box(ray, vec3(0, deck - 0.36, BRIDGE_Z), vec3(BRIDGE_HALF_SPAN, 0.35, 1.38),
        BRIDGE_DECK, info, hit);
    for (int face = 0; face < 2; ++face)
    {
        float signOfFace = face == 0 ? -1.0 : 1.0;
        float z = BRIDGE_Z + signOfFace * 1.23;
        box(ray, vec3(0, deck + 0.86, z), vec3(BRIDGE_HALF_SPAN, 0.055, 0.058),
            BRIDGE_STEEL, info, hit);
        box(ray, vec3(0, deck - 0.12, z + signOfFace * 0.17),
            vec3(BRIDGE_HALF_SPAN, 0.055, 0.062), BRIDGE_STEEL, info, hit);
        // Only the spans adjacent to the ray's crossing of this arch plane can be visible.
        float railT = (z - ray.origin.z) * ray.inverseDirection.z;
        float x = ray.origin.x + railT * ray.direction.x;
        float spacing = BRIDGE_APPROACH_X / 13.0;
        float slot = floor(x / spacing);
        for (int neighbor = -1; neighbor <= 1; ++neighbor)
        {
            float left = (slot + float(neighbor)) * spacing;
            float right = left + spacing;
            if (left < -BRIDGE_APPROACH_X - 0.01 || right > BRIDGE_APPROACH_X + 0.01)
                continue;
            float leftY = bridgeArchHeight(left);
            float rightY = bridgeArchHeight(right);
            capsule(ray, vec3(left, deck + leftY, z), vec3(right, deck + rightY, z),
                    0.106, BRIDGE_STEEL, info, hit);
            box(ray, vec3(left, deck + 0.5 * leftY, z), vec3(0.039, 0.5 * leftY, 0.036),
                BRIDGE_STEEL, info, hit);
            capsule(ray, vec3(left, deck - 0.51, z), vec3(right, deck - 0.15, z),
                    0.047, BRIDGE_STEEL, info, hit);
        }
    }
}

// Landing girders span the cross street and transfer the weight to its four sidewalk corners.
void traceBridgeApproaches(Ray ray, inout Hit hit)
{
    float side = ray.direction.x < 0.0 ? -1.0 : 1.0;
    float x = side * BRIDGE_APPROACH_X;
    float deck = bridgeDeckHeight();
    float footZ = bridgeStairFoot(side);
    float sideEnd = BRIDGE_Z + side * BRIDGE_LANDING_END;
    vec2 xSpan = slab(ray.origin.x, ray.inverseDirection.x,
                      x - BRIDGE_APPROACH_WIDTH, x + BRIDGE_APPROACH_WIDTH);
    vec2 zSpan = slab(ray.origin.z, ray.inverseDirection.z,
                      min(footZ, sideEnd) - 0.11, max(footZ, sideEnd) + 0.11);
    vec2 ySpan = slab(ray.origin.y, ray.inverseDirection.y,
                      cityHeight(min(footZ, sideEnd)), deck + 0.98);
    float enter = max(0.0, max(xSpan.x, max(zSpan.x, ySpan.x)));
    float leave = min(hit.distance, min(xSpan.y, min(zSpan.y, ySpan.y)));
    if (enter >= leave)
        return;

    vec4 info = vec4(0);
    box(ray, vec3(x, deck - 0.19, BRIDGE_Z),
        vec3(BRIDGE_APPROACH_WIDTH, 0.18, BRIDGE_LANDING_END), BRIDGE_DECK, info, hit);
    for (int corner = 0; corner < 2; ++corner)
    {
        float direction = corner == 0 ? -1.0 : 1.0;
        float z = BRIDGE_Z + direction * BRIDGE_CORNER_Z;
        float ground = cityHeight(z) + CURB_HEIGHT;
        float length = deck - ground;
        box(ray, vec3(x, ground + 0.5 * length, z),
            vec3(0.27, 0.5 * length, 0.28), BRIDGE_STEEL, info, hit);
        box(ray, vec3(x, ground + 0.27, z), vec3(0.37, 0.30, 0.38), BRIDGE_DECK, info, hit);
        box(ray, vec3(x, deck - 0.28, z), vec3(0.71, 0.12, 0.37), BRIDGE_STEEL, info, hit);
    }

    float stairTopZ = BRIDGE_Z - side * BRIDGE_LANDING_END;
    float footY = cityHeight(footZ) + CURB_HEIGHT;
    float stairRun = bridgeStairRun(side);
    int steps = int(ceil(stairRun / 0.31));
    float tread = stairRun / float(steps);
    vec2 stairSpan = slab(ray.origin.z, ray.inverseDirection.z, min(stairTopZ, footZ), max(stairTopZ, footZ));
    float firstTreadT = max(enter, stairSpan.x);
    if (firstTreadT < min(leave, stairSpan.y))
    {
        float firstZ = ray.origin.z + firstTreadT * ray.direction.z;
        int first = clamp(int(floor((firstZ - footZ) * side / tread)) - int(side), 0, steps - 1);
        for (int slot = 0; slot < 56; ++slot)
        {
            int stepIndex = first + slot * int(side);
            if (stepIndex < 0 || stepIndex >= steps)
                break;
            float z = footZ + side * (float(stepIndex) + 0.5) * tread;
            if ((z - 0.5 * tread - ray.origin.z) * ray.inverseDirection.z >= hit.distance)
                break;
            float y = mix(footY, deck - 0.01, (float(stepIndex) + 1.0) / float(steps));
            box(ray, vec3(x, y - 0.076, z), vec3(0.726, 0.076, 0.5 * tread), BRIDGE_DECK, info, hit);
        }
    }

    for (int edge = 0; edge < 2; ++edge)
    {
        float signOfEdge = edge == 0 ? -1.0 : 1.0;
        float railingX = x + signOfEdge * 0.67;
        vec3 bottom = vec3(railingX, footY, footZ);
        vec3 top = vec3(railingX, deck, stairTopZ);
        vec3 railHeight = vec3(0, 0.89, 0);
        capsule(ray, bottom + railHeight, top + railHeight, 0.037, BRIDGE_STEEL, info, hit);
        capsule(ray, bottom - vec3(0, 0.045, 0), top - vec3(0, 0.045, 0),
                0.095, BRIDGE_STEEL, info, hit);
        for (int post = 1; post <= 6; ++post)
        {
            vec3 anchor = mix(bottom, top, float(post) / 6.0);
            box(ray, anchor + vec3(0, 0.443, 0), vec3(0.030, 0.445, 0.036), BRIDGE_STEEL, info, hit);
        }
        // The inward side opens into the bridge deck; the outer edge has a continuous guardrail.
        float railLength = signOfEdge == side ? BRIDGE_LANDING_END : 0.5 * (BRIDGE_LANDING_END - 1.38);
        float railZ = signOfEdge == side ? BRIDGE_Z : BRIDGE_Z - side * (1.38 + railLength);
        box(ray, vec3(railingX, deck + 0.89, railZ), vec3(0.040, 0.040, railLength), BRIDGE_STEEL, info, hit);
        if (signOfEdge != side)
            box(ray, vec3(railingX, deck + 0.89, 2.0 * BRIDGE_Z - railZ),
                vec3(0.040, 0.040, railLength), BRIDGE_STEEL, info, hit);
    }
    box(ray, vec3(x, deck + 0.89, sideEnd), vec3(0.70, 0.04, 0.045), BRIDGE_STEEL, info, hit);
}

float laneCenter(int lane)
{
    float side = lane < 2 ? -1.0 : 1.0;
    return (float(lane) - 1.5 + side) * LANE_WIDTH;
}

float laneDirection(int lane)
{
    return lane < 2 ? -1.0 : 1.0;
}

float carSpacing(int lane)
{
    return lane == 0 || lane == 3 ? 26.0 : 19.0;
}

float trafficOffset(int lane)
{
    return laneDirection(lane) * (6.8 + 1.3 * float(lane)) * iTime
         + (lane == 0 ? 20.0 : lane == 1 ? 12.0 : lane == 2 ? 13.0 : 18.0);
}

float carPosition(float cell, int lane)
{
    return (cell + mix(0.24, 0.76, hash(cell + float(lane) * 19.3))) * carSpacing(lane)
         + trafficOffset(lane);
}

void clipCabinPlane(Ray ray, vec3 normal, float boundary,
                    inout float enter, inout float leave, inout vec3 enterNormal)
{
    float delta = boundary - dot(normal, ray.origin);
    float rate = dot(normal, ray.direction);
    if (rate < -0.00001)
    {
        float t = delta / rate;
        if (t > enter)
        {
            enter = t;
            enterNormal = normal;
        }
    }
    else if (rate > 0.00001)
        leave = min(leave, delta / rate);
    else if (delta < 0.0)
        leave = -1.0;
}

void carCabin(Ray ray, float roof, float belt, float lengthScale, vec4 info, inout Hit hit)
{
    float enter = 0.0;
    float leave = hit.distance;
    vec3 normal = vec3(0);
    clipCabinPlane(ray, vec3( 0,  1,  0), roof, enter, leave, normal);
    clipCabinPlane(ray, vec3( 0, -1,  0), -belt, enter, leave, normal);
    clipCabinPlane(ray, vec3( 1, 0.30,  0), 0.85 + 0.30 * belt, enter, leave, normal);
    clipCabinPlane(ray, vec3(-1, 0.30,  0), 0.85 + 0.30 * belt, enter, leave, normal);
    clipCabinPlane(ray, vec3( 0, 1.08,  1), 1.31 * lengthScale + 1.08 * belt, enter, leave, normal);
    clipCabinPlane(ray, vec3( 0, 0.62, -1), 1.44 * lengthScale + 0.62 * belt, enter, leave, normal);
    if (enter < leave && enter > 0.001)
        recordHit(hit, enter, normalize(normal), ray.origin + enter * ray.direction, CAR_GLASS, info);
}

void carBody(Ray ray, float belt, float lengthScale, vec4 info, inout Hit hit)
{
    float longSide = 1.99 * lengthScale;
    float enter = 0.0;
    float leave = hit.distance;
    vec3 normal = vec3(0);
    clipCabinPlane(ray, vec3( 0,  1,  0), belt, enter, leave, normal);
    clipCabinPlane(ray, vec3( 0, -1,  0), -0.30, enter, leave, normal);
    clipCabinPlane(ray, vec3( 0,  0,  1), longSide, enter, leave, normal);
    clipCabinPlane(ray, vec3( 0,  0, -1), longSide, enter, leave, normal);
    for (int edge = 0; edge < 2; ++edge)
    {
        float side = edge == 0 ? -1.0 : 1.0;
        clipCabinPlane(ray, vec3(side, 0, 0), 0.93, enter, leave, normal);
        clipCabinPlane(ray, vec3(side, 0.76, 0), 0.93 + 0.76 * (belt - 0.12),
                       enter, leave, normal);
        clipCabinPlane(ray, vec3(side, 0, 1), 0.79 + longSide, enter, leave, normal);
        clipCabinPlane(ray, vec3(side, 0, -1), 0.79 + longSide, enter, leave, normal);
    }
    if (enter < leave && enter > 0.001)
        recordHit(hit, enter, normalize(normal), ray.origin + enter * ray.direction, PAINT, info);
}

void traceCar(Ray ray, float seed, inout Hit hit)
{
    float previousDistance = hit.distance;
    float model = hash(seed + 15.6);
    float lengthScale = mix(0.87, 1.12, model);
    float belt = model > 0.75 ? 1.0 : 0.82;
    float roof = belt + (model > 0.75 ? 0.85 : 0.59);
    vec4 info = vec4(seed, roof, belt, lengthScale);
    carBody(ray, belt, lengthScale, info, hit);
    box(ray, vec3(0, 0.54, 1.87 * lengthScale), vec3(0.88, 0.20, 0.25 * lengthScale),
        PAINT, info, hit);
    box(ray, vec3(0, 0.55, -1.9 * lengthScale), vec3(0.89, 0.23, 0.21 * lengthScale),
        PAINT, info, hit);
    // The narrower underbody leaves visible gaps between the tyres.
    box(ray, vec3(0, 0.38, 0), vec3(0.76, 0.16, 1.82 * lengthScale), PAINT, info, hit);
    carCabin(ray, roof, belt, lengthScale, info, hit);
    box(ray, vec3(-0.96, belt + 0.03, 0.74 * lengthScale), vec3(0.14, 0.058, 0.10), PAINT, info, hit);
    box(ray, vec3( 0.96, belt + 0.03, 0.74 * lengthScale), vec3(0.14, 0.058, 0.10), PAINT, info, hit);
    for (int wheel = 0; wheel < 4; ++wheel)
    {
        float side = wheel < 2 ? -1.0 : 1.0;
        float axle = wheel % 2 == 0 ? -1.0 : 1.0;
        ellipsoid(ray, vec3(side * 0.89, 0.31, axle * 1.32 * lengthScale),
                  vec3(0.16, 0.31, 0.31), TYRE, info, hit);
    }
    if (hit.distance < previousDistance && hit.material == PAINT)
        hit.local = ray.origin + hit.distance * ray.direction;
}

Ray vehicleRay(Ray ray, float x, float z, vec3 up, vec3 forward)
{
    vec3 offset = ray.origin - vec3(x, cityHeight(z), z);
    vec3 origin = vec3(offset.x, dot(offset, up), dot(offset, forward));
    vec3 direction = vec3(ray.direction.x, dot(ray.direction, up), dot(ray.direction, forward));
    return Ray(origin, direction, inverseDirection(direction));
}

vec3 worldVehicleNormal(vec3 local, vec3 up, vec3 forward)
{
    return vec3(local.x, 0, 0) + up * local.y + forward * local.z;
}

float tramOffset(float side)
{
    // Bound the phase to keep the rail vehicles stable during long sessions.
    return mod((side < 0.0 ? 62.0 : 16.5) + side * 5.0 * iTime, 103.0);
}

void traceTram(Ray ray, inout Hit hit)
{
    float before = hit.distance;
    vec4 info = vec4(0);
    box(ray, vec3(0, 1.54, 0), vec3(1.19, 1.14, 4.26), TRAM, info, hit);
    box(ray, vec3(0, 1.49, 0), vec3(1.09, 1.00, 4.48), TRAM, info, hit);
    box(ray, vec3(0, 2.76, 0), vec3(1.12, 0.13, 4.31), TRAM_ROOF, info, hit);
    box(ray, vec3(0, 2.93, -1.04), vec3(0.67, 0.055, 1.22), TRAM_ROOF, info, hit);
    box(ray, vec3(0, 0.29, 0), vec3(0.77, 0.17, 3.47), TRAM_ROOF, info, hit);
    for (int wheel = 0; wheel < 4; ++wheel)
    {
        float side = wheel < 2 ? -1.0 : 1.0;
        float axle = wheel % 2 == 0 ? -1.0 : 1.0;
        ellipsoid(ray, vec3(side * 0.69, 0.24, axle * 2.75),
                  vec3(0.13, 0.24, 0.24), TRAM_ROOF, info, hit);
    }
    if (hit.distance < before)
        hit.local = ray.origin + hit.distance * ray.direction;
}

void traceTrams(Ray ray, inout Hit hit)
{
    float side = ray.direction.x < 0.0 ? -1.0 : 1.0;
    // Near the optical axis, drift can place the camera on the inner edge of either strip.
    for (int track = 0; track < 2; ++track)
    {
        float facing = track == 0 ? side : -side;
        float x = facing * TRACK_CENTER;
        vec2 span = strip(ray, x - 1.20, x + 1.20, -3.5, 27.3, min(hit.distance, 235.0));
        if (span.x >= span.y || aboveObjectBand(ray, span, 3.06))
            continue;

        float offset = tramOffset(facing);
        float first = ceil((ray.origin.z + span.x * ray.direction.z - 4.65 - offset) / 103.0);
        for (int slot = 0; slot < 3; ++slot)
        {
            float z = (first + float(slot)) * 103.0 + offset;
            if ((z - 4.65 - ray.origin.z) * ray.inverseDirection.z > min(span.y, hit.distance))
                break;
            vec3 up = roadNormal(z);
            vec3 forward = vec3(0, -up.z, up.y) * facing;
            float before = hit.distance;
            traceTram(vehicleRay(ray, x, z, up, forward), hit);
            if (hit.distance < before)
                hit.normal = worldVehicleNormal(hit.normal, up, forward);
        }
    }
}

void traceTraffic(Ray ray, inout Hit hit)
{
    for (int lane = 0; lane < 4; ++lane)
    {
        float x = laneCenter(lane);
        vec2 span = strip(ray, x - 1.10, x + 1.10, -3.5, 26.0, min(hit.distance, 220.0));
        if (span.x >= span.y || aboveObjectBand(ray, span, 2.10))
            continue;

        float spacing = carSpacing(lane);
        float offset = trafficOffset(lane);
        float first = floor((ray.origin.z + span.x * ray.direction.z - offset) / spacing);
        for (int slot = 0; slot < 6; ++slot)
        {
            float cell = first + float(slot);
            float z = carPosition(cell, lane);
            vec2 range = slab(ray.origin.z, ray.inverseDirection.z, z - 2.65, z + 2.65);
            if (range.x > min(span.y, hit.distance))
                break;
            if (range.y < span.x)
                continue;
            vec3 up = roadNormal(z);
            vec3 forward = vec3(0, -up.z, up.y) * laneDirection(lane);
            float before = hit.distance;
            traceCar(vehicleRay(ray, x, z, up, forward), cell + 37.0 * float(lane), hit);
            if (hit.distance < before)
                hit.normal = worldVehicleNormal(hit.normal, up, forward);
        }
    }
}

float walkerLane(float side, float track)
{
    return side * (ROAD_EDGE + 1.48 + 0.83 * track);
}

float walkerBypass(float side, float track)
{
    return side * (ROAD_EDGE + 0.48 + 0.65 * track);
}

float walkerPathX(float side, float track, float z)
{
    float bypass = 1.0 - smoothstep(0.3, 3.5, bridgeApproachDistance(z, side));
    return mix(walkerLane(side, track), walkerBypass(side, track), bypass);
}

float walkerTravel(float side, float track)
{
    return (track < 0.5 ? side : -side) * (1.19 + 0.17 * track) * iTime
         + (side < 0.0 ? -0.9 : 1.8) + track * 4.4;
}

float walkerPosition(float cell, float side, float track)
{
    return (cell + mix(0.18, 0.82, hash(cell + side * 40.0 + track * 16.7))) * 11.8
         + walkerTravel(side, track);
}

void tracePerson(Ray ray, vec3 location, float facing, float seed, inout Hit hit)
{
    float phase = TAU * (iTime * 0.97 + hash(seed + 4.1));
    float stride = sin(phase);
    float bounce = 0.035 * abs(stride);
    float size = mix(0.87, 1.13, hash(seed + 9.1));
    vec3 pelvis = vec3(0, 0.94 + bounce, 0);
    vec3 shoulder = vec3(0, 1.38 + bounce, 0.045 * facing);
    vec3 head = vec3(0, 1.62 + bounce, 0.064 * facing);
    vec4 info = vec4(seed, 0, 0, 0);

    ellipsoid(ray, location + size * (0.48 * pelvis + 0.52 * shoulder),
              size * vec3(0.208, 0.302, 0.143), COAT, info, hit);
    ellipsoid(ray, location + size * head, size * vec3(0.109, 0.137, 0.108), SKIN, info, hit);
    ellipsoid(ray, location + size * (head + vec3(0, 0.077, -0.025 * facing)),
              size * vec3(0.114, 0.086, 0.106), HAIR, info, hit);
    if (hash(seed + 42.7) > 0.59)
    {
        ellipsoid(ray, location + size * (shoulder + vec3(0, -0.23, -0.151 * facing)),
                  size * vec3(0.155, 0.205, 0.073), SHOE, info, hit);
    }
    for (int limb = 0; limb < 2; ++limb)
    {
        float side = limb == 0 ? -1.0 : 1.0;
        float swing = stride * side;
        float lift = max(0.0, cos(phase) * side) * 0.14;
        vec3 hip = pelvis + vec3(side * 0.092, 0, 0);
        float stepZ = swing * facing * 0.30;
        vec3 foot = vec3(side * 0.106, 0.087 + lift + cityGrade(location.z) * stepZ, stepZ);
        vec3 knee = vec3(side * 0.108, 0.50 + lift * 0.5,
                         facing * (swing * 0.11 + lift * 1.16 + 0.042));
        capsule(ray, location + size * hip, location + size * knee, 0.078 * size, TROUSERS, info, hit);
        capsule(ray, location + size * knee, location + size * foot, 0.062 * size, TROUSERS, info, hit);
        ellipsoid(ray, location + size * (foot + vec3(0, -0.039, 0.063 * facing)),
                  size * vec3(0.074, 0.05, 0.124), SHOE, info, hit);

        vec3 arm = shoulder + vec3(side * 0.174, -0.031, 0);
        vec3 elbow = arm + vec3(side * 0.055, -0.193, -swing * facing * 0.12);
        vec3 hand = elbow + vec3(-side * 0.018, -0.169, facing * (0.041 - swing * 0.11));
        capsule(ray, location + size * arm, location + size * elbow, 0.064 * size, COAT, info, hit);
        capsule(ray, location + size * elbow, location + size * hand, 0.052 * size, COAT, info, hit);
        ellipsoid(ray, location + size * hand, size * vec3(0.047, 0.061, 0.045), SKIN, info, hit);
    }
}

void traceWalkers(Ray ray, inout Hit hit)
{
    float side = ray.direction.x < 0.0 ? -1.0 : 1.0;
    for (int path = 0; path < 2; ++path)
    {
        float track = float(path);
        float lane = walkerLane(side, track);
        float bypass = walkerBypass(side, track);
        vec2 span = strip(ray, min(lane, bypass) - 0.38, max(lane, bypass) + 0.38,
                          -3.5, 26.0, min(hit.distance, 145.0));
        if (span.x >= span.y || aboveObjectBand(ray, span, 2.30))
            continue;
        float first = floor((ray.origin.z + span.x * ray.direction.z - walkerTravel(side, track)) / 11.8);
        for (int slot = 0; slot < 6; ++slot)
        {
            float cell = first + float(slot);
            float z = walkerPosition(cell, side, track);
            vec2 range = slab(ray.origin.z, ray.inverseDirection.z, z - 0.56, z + 0.56);
            if (range.x > min(span.y, hit.distance))
                break;
            if (range.y >= span.x)
                tracePerson(ray, vec3(walkerPathX(side, track, z), cityHeight(z) + sidewalkHeight(z), z),
                            path == 0 ? side : -side,
                            cell + side * 47.0 + track * 19.0, hit);
        }
    }
}

void traceStreetFurniture(Ray ray, inout Hit hit)
{
    float side = ray.direction.x < 0.0 ? -1.0 : 1.0;
    float curb = ROAD_EDGE - 0.45;
    float outer = ROAD_EDGE + 2.15;
    vec2 span = strip(ray, min(side * curb, side * outer), max(side * curb, side * outer),
                      -3.5, 30.0, min(hit.distance, 180.0));
    if (span.x >= span.y || aboveObjectBand(ray, span, 6.6))
        return;

    float first = floor((ray.origin.z + span.x * ray.direction.z) / 18.0);
    for (int slot = 0; slot < 10; ++slot)
    {
        float cell = first + float(slot);
        float z = cell * 18.0 + (side > 0.0 ? 5.3 : 3.2);
        if ((cell * 18.0 - ray.origin.z) * ray.inverseDirection.z > min(span.y, hit.distance))
            break;
        if (crossStreetDistance(z) > CROSS_STREET_HALF_WIDTH + 1.5 &&
            bridgeApproachDistance(z, side) > 1.9)
        {
            float base = cityHeight(z);
            float poleX = ROAD_EDGE + 0.46;
            box(ray, vec3(side * poleX, base + 2.94, z), vec3(0.061, 2.78, 0.061), POLE, vec4(0), hit);
            box(ray, vec3(side * poleX, base + 0.38, z), vec3(0.125, 0.22, 0.125), POLE, vec4(0), hit);
            box(ray, vec3(side * (poleX - 0.21), base + 5.71, z), vec3(0.26, 0.048, 0.048), POLE, vec4(0), hit);
            box(ray, vec3(side * (poleX - 0.42), base + 5.69, z), vec3(0.12, 0.069, 0.235), POLE, vec4(0), hit);
            box(ray, vec3(side * (poleX - 0.42), base + 5.62, z), vec3(0.087, 0.025, 0.189), LAMP, vec4(0), hit);
        }

        float treeZ = cell * 18.0 + (side > 0.0 ? 13.2 : 14.1);
        if (crossStreetDistance(treeZ) < CROSS_STREET_HALF_WIDTH + 2.0 ||
            bridgeApproachDistance(treeZ, side) < 1.9)
            continue;
        float treeX = side * (ROAD_EDGE + 0.72);
        float treeBase = cityHeight(treeZ);
        float seed = hash(cell + side * 13.1);
        box(ray, vec3(treeX, treeBase + 0.37, treeZ), vec3(0.50, 0.22, 0.80), PLANTER, vec4(0), hit);
        box(ray, vec3(treeX, treeBase + 1.43, treeZ), vec3(0.12, 0.97, 0.12), BARK, vec4(0), hit);
        ellipsoid(ray, vec3(treeX, treeBase + 3.26, treeZ), vec3(0.98, 1.05, 1.05), LEAVES, vec4(seed), hit);
        ellipsoid(ray, vec3(treeX - side * 0.38, treeBase + 3.08, treeZ - 0.40),
                  vec3(0.71, 0.78, 0.82), LEAVES, vec4(seed + 0.13), hit);
        ellipsoid(ray, vec3(treeX + side * 0.59, treeBase + 3.30, treeZ + 0.39),
                  vec3(0.70, 0.72, 0.73), LEAVES, vec4(seed + 0.27), hit);
    }
}

float lineMask(float distanceFromCenter, float halfWidth, float pixelSize)
{
    return 1.0 - smoothstep(halfWidth - pixelSize, halfWidth + pixelSize, abs(distanceFromCenter));
}

vec3 sunDirection()
{
    float angle = radians(uSunElevation);
    return normalize(vec3(-0.021, sin(angle), cos(angle)));
}

vec3 skyColor(vec3 direction, vec3 sun, float pixelSize)
{
    float elevation = max(0.0, direction.y);
    float gap = length(direction - sun);
    vec3 horizon = vec3(0.79, 0.398, 0.238);
    vec3 zenith = vec3(0.154, 0.224, 0.403);
    vec3 color = mix(horizon, zenith, smoothstep(0.0, 0.78, pow(elevation, 0.44)));
    color += vec3(0.69, 0.19, 0.056) * exp(-gap * 6.0);
    color += vec3(0.79, 0.29, 0.071) * exp(-gap * gap * 132.0);

    // Project an anisotropic cloud layer onto the sky, with distance-compressed detail at the horizon.
    vec2 cloudUV = direction.xz / (0.18 + elevation) * vec2(3.4, 8.1);
    cloudUV.x += iTime * 0.004;
    float clouds = 0.53 * noise2(cloudUV) + 0.29 * noise2(cloudUV * 2.13 + 3.7)
                 + 0.12 * noise2(cloudUV * 4.97 - 7.9) + 0.06 * noise2(cloudUV * 9.14);
    float streak = smoothstep(0.48, 0.75, clouds) * smoothstep(0.028, 0.17, elevation);
    vec3 cloudShade = mix(vec3(0.38, 0.40, 0.45), vec3(0.99, 0.57, 0.37), exp(-gap * 4.7));
    color = mix(color, cloudShade, 0.67 * streak);
    float rim = smoothstep(0.025, 0.19, noise2(cloudUV - vec2(0, 0.19)) - noise2(cloudUV));
    color += vec3(0.44, 0.23, 0.12) * streak * rim;

    float disk = 1.0 - smoothstep(0.031 - pixelSize, 0.031 + pixelSize, gap);
    vec3 solarDisk = mix(vec3(3.8, 2.05, 0.78), vec3(4.4, 3.3, 1.74),
                       smoothstep(-0.033, 0.033, direction.y - sun.y));
    return mix(color, solarDisk, disk * (1.0 - 0.45 * streak));
}

vec3 atmosphericColor(vec3 direction, vec3 sun)
{
    float glow = exp(-6.1 * length(direction - sun));
    return mix(vec3(0.23, 0.260, 0.344), vec3(0.83, 0.359, 0.176), 0.23 + 0.69 * glow);
}

float carShadows(vec2 p)
{
    float side = p.x < 0.0 ? -1.0 : 1.0;
    if (abs(p.x) < LANE_WIDTH)
    {
        float offset = tramOffset(side);
        float z = round((p.y + 0.8 - offset) / 103.0) * 103.0 + offset;
        vec2 contact = vec2((abs(p.x) - TRACK_CENTER) / 1.45, (p.y - z + 0.8) / 5.35);
        return 1.0 - 0.71 * (1.0 - smoothstep(0.35, 1.10, length(contact)));
    }
    int lane = p.x < 0.0 ? 1 : 2;
    if (abs(p.x) >= 2.0 * LANE_WIDTH)
        lane = p.x < 0.0 ? 0 : 3;
    float x = laneCenter(lane);
    float spacing = carSpacing(lane);
    float cell = floor((p.y + 1.0 - trafficOffset(lane)) / spacing);
    float z = carPosition(cell, lane);
    float another = carPosition(cell + (p.y + 1.0 > z ? 1.0 : -1.0), lane);
    float d = min(abs(p.y - z + 1.0), abs(p.y - another + 1.0));
    float shadow = length(vec2((p.x - x) / 1.18, d / 3.04));
    return 1.0 - 0.72 * (1.0 - smoothstep(0.28, 1.21, shadow));
}

float walkerShadows(vec2 p)
{
    float side = p.x < 0.0 ? -1.0 : 1.0;
    float light = 1.0;
    for (int path = 0; path < 2; ++path)
    {
        float track = float(path);
        float cell = floor((p.y + 0.29 - walkerTravel(side, track)) / 11.8);
        float z = walkerPosition(cell, side, track);
        float x = walkerPathX(side, track, z);
        float d = length(vec2((p.x - x) / 0.43, (p.y - z + 0.3) / 1.0));
        light *= 1.0 - 0.55 * (1.0 - smoothstep(0.32, 1.0, d));
    }
    return light;
}

float laneArrow(float x, float z, float pixelSize)
{
    float side = x < 0.0 ? -1.0 : 1.0;
    vec2 p = vec2(abs(x) - 2.5 * LANE_WIDTH, side * (mod(z + 23.0, BLOCK) - 36.0));
    float width = 0.49 * clamp((1.29 - p.y) / 0.91, 0.0, 1.0);
    float head = lineMask(p.x, width, pixelSize * 0.45)
               * smoothstep(0.30 - pixelSize, 0.30 + pixelSize, p.y)
               * (1.0 - smoothstep(1.29 - pixelSize, 1.29 + pixelSize, p.y));
    float shaft = lineMask(p.x, 0.102, pixelSize * 0.45)
                * lineMask(p.y + 0.45, 0.81, pixelSize);
    return max(head, shaft);
}

vec3 streetMaterial(Hit hit, vec3 sun, float pixelSize)
{
    vec3 p = hit.local;
    float x = abs(p.x);
    float z = p.z;
    float crossing = crossStreetDistance(z);
    float closeDetail = 1.0 - smoothstep(0.031, 0.19, pixelSize);
    float grain = (hash2(floor(p.xz * 90.0)) - 0.5) * closeDetail;
    if (hit.material == PAVEMENT)
    {
        float stoneNoise = noise2(p.xz * 0.43);
        vec3 stone = mix(vec3(0.158, 0.157, 0.149), vec3(0.258, 0.249, 0.227), stoneNoise);
        vec2 tile = fract(vec2(x - ROAD_EDGE, z) / vec2(1.18, 1.53) + 0.5);
        float groove = min(tile.x, tile.y);
        stone *= 1.0 - 0.27 * (1.0 - smoothstep(0.008, 0.045 + pixelSize, groove)) * closeDetail;
        if (x < ROAD_EDGE + 0.23)
            stone = mix(vec3(0.31, 0.28, 0.26), vec3(0.47, 0.39, 0.30), hit.normal.y);
        if (uPedestrians && x > ROAD_EDGE + 0.20 && x < ROAD_EDGE + 3.0)
            stone *= walkerShadows(p.xz);
        float wallShade = 1.0 - 0.41 * smoothstep(ROAD_EDGE + 2.43, ROAD_EDGE + 5.4, x);
        vec3 curbBounce = vec3(0.033, 0.012, 0.005) * smoothstep(0.0, 7.0, crossing);
        return (stone + grain * 0.038 + curbBounce) * wallShade;
    }

    float worn = noise2(vec2(x * 2.1, z * 0.29)) * 0.51 + noise2(p.xz * 0.31) * 0.49;
    float wheelTrack = lineMask(abs(mod(x, LANE_WIDTH) - TRACK_CENTER) - 0.70, 0.23, 0.30);
    vec3 asphalt = mix(vec3(0.047, 0.055, 0.064), vec3(0.110, 0.111, 0.116), worn);
    float aggregate = noise2(p.xz * 19.1) - 0.5;
    asphalt += (0.054 * aggregate + grain * 0.033) * closeDetail;
    asphalt *= 1.0 - 0.13 * wheelTrack;
    vec3 toward = normalize(vec3(p.x * 0.46, 0.14 * z, z + 20.0));
    float litStrip = exp(-21.0 * abs(toward.x - sun.x)) * smoothstep(-9.0, 52.0, z);
    asphalt += vec3(0.181, 0.075, 0.024) * litStrip * (0.38 + 0.62 * worn);

    float dash = lineMask(mod(z + 4.0, 9.2) - 4.6, 2.21, pixelSize);
    float lanes = lineMask(x - 2.0 * LANE_WIDTH, 0.072, pixelSize * 0.4) * dash;
    float transitBoundary = lineMask(x - LANE_WIDTH, 0.082, pixelSize * 0.4);
    float edge = lineMask(x - (ROAD_EDGE - 0.22), 0.070, pixelSize * 0.4);
    float middle = lineMask(x - 0.13, 0.052, pixelSize * 0.32);
    float streetGap = smoothstep(4.8, 5.05 + pixelSize, crossing);
    float white = max(max(lanes, edge), transitBoundary) * streetGap;
    float crosswalk = lineMask(crossing - 5.0, 0.96, pixelSize)
                    * lineMask(mod(x + 0.15, 1.14) - 0.57, 0.32, pixelSize * 0.5)
                    * step(x, ROAD_EDGE - 0.26);
    float stopBar = lineMask(crossing - 7.0, 0.12, pixelSize) *
                    step(mod(z - CROSS_STREET_Z, BLOCK) < 0.5 * BLOCK ? p.x : -p.x, -LANE_WIDTH) *
                    step(x, ROAD_EDGE - 0.24);
    float sideCrosswalk = lineMask(x - (ROAD_EDGE + 1.85), 1.05, pixelSize * 0.5)
                        * lineMask(mod(z, 0.85) - 0.425, 0.22, pixelSize);
    white = max(white, max(max(crosswalk, sideCrosswalk), stopBar));
    white = max(white, laneArrow(p.x, z, pixelSize));
    float paintWear = (0.74 + 0.24 * noise2(p.xz * 7.6)) * (0.94 + grain * 0.12);
    asphalt = mix(asphalt, vec3(0.46, 0.441, 0.397), white * paintWear);
    asphalt = mix(asphalt, vec3(0.64, 0.425, 0.144), middle * streetGap * paintWear);
    float railDistance = abs(abs(x - TRACK_CENTER) - RAIL_GAUGE * 0.5);
    float railDetail = 1.0 - smoothstep(0.14, 0.30, pixelSize);
    float groove = lineMask(railDistance, 0.073, pixelSize * 0.36) * railDetail;
    float steel = lineMask(railDistance - 0.016, 0.034, pixelSize * 0.26) * railDetail;
    asphalt = mix(asphalt, vec3(0.018, 0.021, 0.025), 0.82 * groove);
    asphalt = mix(asphalt, mix(vec3(0.23, 0.255, 0.29), vec3(0.64, 0.44, 0.26), litStrip), steel);
    if (uTraffic && x < ROAD_EDGE - 0.35)
        asphalt *= carShadows(p.xz);
    if (uPedestrians && x > ROAD_EDGE)
        asphalt *= walkerShadows(p.xz);
    return asphalt * (1.0 - 0.09 * smoothstep(ROAD_EDGE - 1.4, ROAD_EDGE + 0.1, x));
}

vec3 buildingMaterial(Hit hit, vec3 position, vec3 normal, vec3 view, float footprint)
{
    float style = hit.info.y;
    float seed = hit.info.x;
    vec3 facade = style < 0.5 ? vec3(0.082, 0.125, 0.135)
                : style < 1.5 ? vec3(0.35, 0.319, 0.26)
                : style < 2.5 ? vec3(0.273, 0.145, 0.101)
                              : vec3(0.154, 0.175, 0.205);
    facade *= mix(0.81, 1.14, hash(seed + 12.1));
    vec3 metal = mix(facade, vec3(0.130, 0.151, 0.164), 0.58);
    if (hit.material == ROOF || normal.y > 0.5)
    {
        float roofWear = noise2(position.xz * 0.54);
        float shingle = noise2(position.xz * 13.7) * (1.0 - smoothstep(0.018, 0.17, footprint));
        float seams = lineMask(fract(position.x / 2.05) - 0.5, 0.011, footprint * 0.3)
                    * (1.0 - smoothstep(0.12, 0.32, footprint));
        vec3 membrane = mix(vec3(0.119, 0.125, 0.129), vec3(0.249, 0.230, 0.201), roofWear);
        return (mix(membrane, metal, 0.19 + 0.40 * max(0.0, 1.0 - normal.y)) + shingle * 0.027)
             * (1.0 - 0.20 * seams * normal.y);
    }

    float u = abs(normal.x) > 0.5 ? hit.local.z : hit.local.x;
    float y = position.y - hit.info.w;
    if (hit.material == PODIUM)
    {
        float column = fract(u / 2.8 + 0.5);
        float storefront = lineMask(column - 0.5, 0.43, footprint / 2.8)
                         * smoothstep(0.34, 0.48, y) * (1.0 - smoothstep(2.20, 2.28, y));
        float lit = hash2(vec2(floor(u / 2.8 + 0.5), seed));
        float room = lineMask(fract(u / 0.92 + 0.5) - 0.5, 0.45, footprint);
        vec3 glass = vec3(0.043, 0.066, 0.074);
        glass = mix(glass, vec3(0.54, 0.32, 0.15) * (0.35 + 0.65 * room),
                    smoothstep(0.36, 0.94, lit));
        glass *= 0.66 + 0.34 * smoothstep(0.38, 1.36, y);
        float cornice = lineMask(y - 3.02, 0.083, footprint);
        float canopy = lineMask(y - 2.38, 0.095, footprint) * room;
        vec3 base = mix(facade * 0.57, glass, storefront) + vec3(0.11, 0.063, 0.023) * canopy;
        return mix(base, metal * 0.72, cornice * 0.82);
    }

    vec2 size = style < 0.5 ? vec2(1.32, 2.47) : style < 1.5 ? vec2(1.68, 2.38)
              : style < 2.5 ? vec2(1.74, 2.22) : vec2(1.18, 2.64);
    vec2 grid = vec2(u, y - 0.37) / size + vec2(0.5, 0.0);
    vec2 bay = fract(grid);
    vec2 frame = style < 0.5 ? vec2(0.458, 0.415) : style < 1.5 ? vec2(0.318, 0.355)
               : style < 2.5 ? vec2(0.321, 0.314) : vec2(0.375, 0.427);
    vec2 fw = min(vec2(0.37), vec2(footprint) / size);
    float windows = lineMask(bay.x - 0.5, frame.x, fw.x)
                  * lineMask(bay.y - 0.5, frame.y, fw.y);
    float detail = 1.0 - smoothstep(0.12, 0.53, footprint);
    float room = hash2(floor(grid) + seed * vec2(1.7, -2.6));
    float fresnel = pow(1.0 - clamp(-dot(view, normal), 0.0, 1.0), 3.0);
    vec3 reflected = reflect(view, normal);
    float reflectedSky = smoothstep(-0.22, 0.29, reflected.y + 0.016 * y);
    float oppositeWall = noise2(vec2(u * 0.18 + reflected.z * 1.31, y * 0.094) + seed);
    vec3 reflection = mix(vec3(0.073, 0.086, 0.102), vec3(0.216, 0.319, 0.417), reflectedSky);
    reflection *= 0.54 + 0.46 * oppositeWall;
    vec3 glass = mix(vec3(0.025, 0.035, 0.044) * (0.75 + 0.50 * room), reflection, 0.42 + 0.58 * fresnel);
    float lit = smoothstep(0.84, 0.96, room);
    float tint = hash(room * 94.12 + seed);
    vec3 interior = mix(vec3(0.61, 0.31, 0.123), vec3(0.75, 0.657, 0.47), tint);
    float blinds = 0.79 + 0.21 * sin(bay.y * 117.0) * (1.0 - smoothstep(0.018, 0.093, footprint));
    glass = mix(glass, interior * blinds * (0.32 + 0.68 * smoothstep(0.18, 0.82, bay.y)),
                lit * detail * (0.82 - 0.42 * fresnel));
    float sill = lineMask(bay.y - 0.13, 0.029, fw.y) * detail;
    float rib = lineMask(bay.x - 0.5, 0.018, fw.x) * windows * detail;
    float horizontal = lineMask(bay.y - 0.025, style < 0.5 ? 0.021 : 0.039, fw.y);
    float alternate = mod(floor(grid.y), 4.0) < 1.0 ? 1.0 : 0.17;
    facade += 0.075 * (horizontal * alternate + sill * 0.48) * vec3(1.0, 0.82, 0.68);
    float materialDetail = 1.0 - smoothstep(0.025, 0.28, footprint);
    float wallWeather = noise2(vec2(u * 0.36, y * 0.18) + seed);
    facade *= 0.78 + 0.28 * wallWeather;
    if (style > 1.5 && style < 2.5)
    {
        vec2 bricks = vec2(u / 0.36, y / 0.105);
        bricks.x += mod(floor(bricks.y), 2.0) * 0.5;
        vec2 joint = abs(fract(bricks) - 0.5);
        float mortar = smoothstep(0.41, 0.495, max(joint.x, joint.y));
        float brickColor = hash2(floor(bricks) + seed);
        facade *= 1.0 + materialDetail * (0.20 * (brickColor - 0.5) - 0.30 * mortar);
    }
    float recess = 1.0 - 0.32 * detail * smoothstep(0.58, 0.99, bay.y);
    vec3 result = mix(facade, mix(glass * recess, metal, rib * 0.82), windows);
    float roofTrim = lineMask(hit.local.y - hit.info.z + 0.20, 0.18, footprint);
    return mix(result, metal * 1.06, roofTrim);
}

vec3 carColor(float seed)
{
    float variant = hash(seed + 7.9);
    if (variant < 0.19) return vec3(0.35, 0.065, 0.042);
    if (variant < 0.34) return vec3(0.071, 0.28, 0.30);
    if (variant < 0.53) return vec3(0.56, 0.59, 0.58);
    if (variant < 0.67) return vec3(0.58, 0.33, 0.088);
    if (variant < 0.84) return vec3(0.102, 0.16, 0.243);
    return vec3(0.24, 0.239, 0.24);
}

vec3 vehicleMaterial(Hit hit, float footprint, float facing)
{
    vec3 p = hit.local;
    float z = p.z;
    float x = abs(p.x);
    float lengthScale = hit.info.w;
    float belt = hit.info.z;
    vec3 paint = carColor(hit.info.x);
    if (hit.material == TYRE)
    {
        float rim = length(p.yz);
        float hub = 1.0 - smoothstep(0.54, 0.64, rim);
        float spoke = 0.5 + 0.5 * cos(5.0 * atan(p.z, p.y) + 19.0 * iTime);
        return mix(vec3(0.027, 0.025, 0.031), mix(vec3(0.108), vec3(0.37), spoke), hub);
    }
    if (hit.material == CAR_GLASS)
    {
        float roof = step(0.975, hit.normal.y);
        float pillar = lineMask(z - 0.02, 0.049, footprint) * step(0.71, abs(hit.normal.x));
        float border = 1.0 - smoothstep(0.028, 0.071, p.y - belt);
        vec3 glass = mix(vec3(0.032, 0.062, 0.095), vec3(0.142, 0.197, 0.239),
                         clamp((p.y - belt) / 0.52, 0.0, 1.0));
        glass += vec3(0.137, 0.183, 0.206) * pow(1.0 - facing, 2.0);
        float reflectedTower = smoothstep(0.31, 0.71, noise2(vec2(p.x * 6.1, z * 2.7)));
        glass *= 0.55 + 0.45 * reflectedTower;
        return mix(glass, paint, max(roof, max(pillar, border)));
    }

    float end = step(1.98 * lengthScale, abs(z));
    float headLamp = lineMask(x - 0.70, 0.18, footprint) * lineMask(p.y - 0.65, 0.075, footprint);
    float grill = step(x, 0.57) * lineMask(p.y - 0.515, 0.057, footprint);
    vec3 front = mix(paint, vec3(0.042, 0.048, 0.056), grill);
    front = mix(front, vec3(1.63, 1.22, 0.76), headLamp);
    float tailLamp = lineMask(x - 0.68, 0.18, footprint) * lineMask(p.y - 0.65, 0.068, footprint);
    float plate = lineMask(x, 0.205, footprint) * lineMask(p.y - 0.50, 0.053, footprint);
    vec3 rear = mix(paint, vec3(0.55, 0.52, 0.42), plate);
    rear = mix(rear, vec3(1.04, 0.072, 0.049), tailLamp);
    float molding = lineMask(p.y - 0.52, 0.026, footprint) * step(0.87, x);
    vec3 body = mix(paint, vec3(0.039, 0.044, 0.057), 0.58 * molding);
    return mix(body, z > 0.0 ? front : rear, end);
}

vec3 personMaterial(int material, float seed)
{
    if (material == SKIN)
        return mix(vec3(0.25, 0.108, 0.064), vec3(0.62, 0.36, 0.229), hash(seed + 0.8));
    if (material == HAIR || material == SHOE)
        return mix(vec3(0.047, 0.03, 0.033), vec3(0.134, 0.089, 0.062), hash(seed + 28.2));
    if (material == TROUSERS)
        return mix(vec3(0.044, 0.053, 0.086), vec3(0.136, 0.156, 0.183), hash(seed + 12.2));
    float tint = hash(seed + 4.9);
    if (tint < 0.20) return vec3(0.43, 0.102, 0.075);
    if (tint < 0.41) return vec3(0.081, 0.215, 0.23);
    if (tint < 0.62) return vec3(0.60, 0.44, 0.26);
    if (tint < 0.81) return vec3(0.28, 0.13, 0.16);
    return vec3(0.62, 0.61, 0.56);
}

vec3 tramMaterial(Hit hit, float footprint, float incidence)
{
    vec3 p = hit.local;
    if (hit.material == TRAM_ROOF)
    {
        if (p.y < 0.55)
            return vec3(0.048, 0.042, 0.045);
        float ribs = lineMask(fract(p.z * 2.4) - 0.5, 0.07, footprint * 0.66);
        return vec3(0.37, 0.33, 0.27) * (1.0 - 0.26 * ribs);
    }

    vec3 paint = mix(vec3(0.41, 0.057, 0.037), vec3(0.69, 0.46, 0.25),
                     smoothstep(1.54 - footprint, 1.54 + footprint, p.y));
    bool end = abs(p.z) > 4.2 && abs(hit.normal.z) > 0.65;
    float u = end ? p.x : p.z;
    float paneSpace = end ? 0.73 : 1.22;
    float pane = fract(u / paneSpace + 0.5) - 0.5;
    float windows = lineMask(pane, 0.405, min(0.27, footprint / paneSpace))
                  * lineMask(p.y - 2.04, 0.283, footprint);
    vec3 glass = mix(vec3(0.038, 0.033, 0.043), vec3(0.238, 0.280, 0.335),
                     pow(1.0 - incidence, 2.0));
    glass += vec3(0.225, 0.126, 0.054) * pow(max(0.0, 1.0 - abs(pane) * 2.0), 2.0);
    paint = mix(paint, glass, windows);
    if (end)
    {
        float lamp = lineMask(abs(p.x) - 0.72, 0.12, footprint) * lineMask(p.y - 1.03, 0.092, footprint);
        paint += lamp * (p.z > 0.0 ? vec3(1.62, 1.06, 0.50) : vec3(1.43, 0.073, 0.031));
    }
    return paint;
}

float streetSunVisibility(vec3 position, vec3 sun)
{
    // The illuminated side of the avenue follows the same primary volumes as the camera pass.
    if (abs(position.x) > ROAD_EDGE + 3.02)
        return 0.38;
    vec3 origin = position + vec3(0.0, 0.025, 0.0);
    Ray shadowRay = Ray(origin, sun, inverseDirection(sun));
    Hit occluder = Hit(180.0, vec3(0), vec3(0), SKY, vec4(0));
    traceBuildings(shadowRay, true, occluder);
    if (occluder.material == SKY && position.z < BRIDGE_Z)
        traceBridge(shadowRay, occluder);
    return occluder.material == SKY ? 1.0 : mix(0.12, 0.67, smoothstep(45.0, 180.0, occluder.distance));
}

vec3 shade(Ray ray, Hit hit, vec3 sun, float pixelSize)
{
    if (hit.material == SKY)
        return skyColor(ray.direction, sun, pixelSize);

    vec3 p = ray.origin + hit.distance * ray.direction;
    vec3 n = hit.normal;
    float height = max(0.0, p.y - cityHeight(p.z));
    float incidence = max(0.13, -dot(n, ray.direction));
    float footprint = hit.distance * pixelSize / sqrt(incidence);
    vec3 color;
    if (hit.material <= PAVEMENT)
        color = streetMaterial(hit, sun, footprint);
    else if (hit.material <= ROOF)
        color = buildingMaterial(hit, p, n, ray.direction, footprint);
    else if (hit.material <= TYRE)
        color = vehicleMaterial(hit, footprint, incidence);
    else if (hit.material <= HAIR)
        color = personMaterial(hit.material, hit.info.x);
    else if (hit.material == POLE)
        color = vec3(0.076, 0.091, 0.108);
    else if (hit.material == LAMP)
        color = hit.info.x > 0.5 ? vec3(1.0, 0.13, 0.053) : vec3(1.48, 0.95, 0.46);
    else if (hit.material == BRIDGE_STEEL)
        color = vec3(0.065, 0.052, 0.048) + vec3(0.077, 0.050, 0.026) * max(0.0, n.y);
    else if (hit.material == BRIDGE_DECK || hit.material == PLANTER)
        color = mix(vec3(0.145, 0.117, 0.107), vec3(0.32, 0.25, 0.202), noise2(p.xz * 2.0 + p.y));
    else if (hit.material == TRAM || hit.material == TRAM_ROOF)
        color = tramMaterial(hit, footprint, incidence);
    else if (hit.material == SHOP_SIGN)
    {
        vec2 panel = hit.local.xy;
        float emblem = lineMask(length(panel - vec2(0.0, 0.13)) - 0.192, 0.065, footprint);
        float caption = lineMask(panel.x, 0.35, footprint) * lineMask(panel.y + 0.31, 0.048, footprint);
        vec3 ink = hit.info.x < 0.0 ? vec3(0.44, 0.099, 0.049) : vec3(0.065, 0.225, 0.24);
        color = mix(vec3(1.13, 0.79, 0.50), ink, max(emblem, caption));
    }
    else if (hit.material == LEAVES)
    {
        vec2 leaves = p.xz * 8.0 + p.y * vec2(2.0, 14.0);
        float dapple = 0.62 * noise2(leaves * 0.48) + 0.38 * noise2(leaves * 3.7);
        color = mix(vec3(0.037, 0.070, 0.028), vec3(0.171, 0.220, 0.075),
                    0.81 * dapple + 0.19 * hit.info.x);
    }
    else
        color = vec3(0.099, 0.074, 0.063);

    vec3 fill = vec3(0.52, 0.51, 0.64) + n.y * vec3(0.18, 0.20, 0.26);
    fill += max(0.0, n.x) * vec3(0.105, 0.049, 0.014);
    fill *= mix(0.84, 1.18, smoothstep(0.0, 15.0, height));
    float daylight = max(dot(n, sun), 0.0);
    if (hit.material <= PAVEMENT && daylight > 0.0)
        daylight *= streetSunVisibility(p, sun);
    if (hit.material != LAMP && hit.material != SHOP_SIGN)
        color *= fill + daylight * vec3(1.22, 0.63, 0.35);
    if (hit.material == PAINT || hit.material == CAR_GLASS || hit.material == TRAM)
    {
        vec3 mirror = reflect(ray.direction, n);
        float gloss = pow(max(0.0, dot(mirror, sun)), 64.0);
        float clearcoat = pow(1.0 - incidence, 4.0) * smoothstep(-0.12, 0.50, mirror.y);
        color += vec3(0.61, 0.33, 0.16) * gloss + vec3(0.092, 0.133, 0.157) * clearcoat;
    }
    float extinction = 0.0027 + 0.0019 * exp(-0.11 * height);
    float fog = 1.0 - exp(-pow(hit.distance * extinction, 1.37));
    return mix(color, atmosphericColor(ray.direction, sun), fog);
}

void mainImage(out vec4 color, in vec2 pixel)
{
    vec2 uv = (pixel - 0.5 * iResolution.xy) / iResolution.y;
    float time = uCameraDrift ? iTime : 0.0;
    float cameraZ = -24.0 + 1.35 * sin(time * 0.19);
    vec3 origin = vec3(0.27 * sin(time * 0.23), cityHeight(cameraZ) + 22.5 + 0.10 * sin(time * 0.32),
                       cameraZ);
    vec3 forward = normalize(vec3(-0.006 * sin(time * 0.23), -0.10, 1.0));
    vec3 right = normalize(cross(vec3(0, 1, 0), forward));
    vec3 up = cross(forward, right);
    float focalLength = 0.535;
    vec3 direction = normalize(focalLength * forward + uv.x * right + uv.y * up);
    Ray ray = Ray(origin, direction, inverseDirection(direction));
    Hit hit = Hit(FAR, vec3(0), vec3(0), SKY, vec4(0));
    traceGround(ray, hit);
    traceBridge(ray, hit);
    traceBridgeApproaches(ray, hit);
    traceBuildings(ray, false, hit);
    traceStreetFurniture(ray, hit);
    if (uTraffic)
    {
        traceTraffic(ray, hit);
        traceTrams(ray, hit);
    }
    if (uPedestrians)
        traceWalkers(ray, hit);

    float pixelSize = 1.0 / (iResolution.y * focalLength);
    vec3 sun = sunDirection();
    vec3 linearColor = shade(ray, hit, sun, pixelSize);
    // Filmic tone mapping before display gamma keeps low-angle sun and windows in range.
    vec3 exposed = max(linearColor, vec3(0)) * 1.18;
    vec3 graded = clamp(exposed * (2.51 * exposed + 0.03) /
                       (exposed * (2.43 * exposed + 0.59) + 0.14), 0.0, 1.0);
    graded = pow(graded, vec3(1.0 / 2.2));
    color = vec4(graded + (hash2(pixel) - 0.5) / 255.0, 1.0);
}

void main()
{
    mainImage(outColor, gl_FragCoord.xy);
}
