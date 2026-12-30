export interface Point2D {
  x: number;
  y: number;
}

/** 3x3 row-major homography matrix [h0, h1, h2, h3, h4, h5, h6, h7, h8] */
export type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

/** Ordered corners matching ArUco IDs: 0=Top-Left, 1=Top-Right, 2=Bottom-Right, 3=Bottom-Left */
export type QuadCorners = readonly [Point2D, Point2D, Point2D, Point2D];

const UNIT_QUAD: QuadCorners = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) {
      return null;
    }
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes the 3x3 projective homography H mapping source quad -> destination quad.
 */
export function computeHomography(src: QuadCorners, dst: QuadCorners): Matrix3x3 | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinear8(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Computes H mapping normalized keyboard rectangle [0,1]x[0,1] -> screen quad corners.
 */
export function computeUnitToQuadHomography(dst: QuadCorners): Matrix3x3 | null {
  return computeHomography(UNIT_QUAD, dst);
}

/**
 * Computes the analytical inverse of a 3x3 matrix.
 */
export function invertHomography(H: Matrix3x3): Matrix3x3 | null {
  const [a, b, c, d, e, f, g, h, i] = H;
  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;

  const det = a * c00 + b * c01 + c * c02;
  if (Math.abs(det) < 1e-12) return null;
  const invDet = 1 / det;

  return [
    c00 * invDet, c10 * invDet, c20 * invDet,
    c01 * invDet, c11 * invDet, c21 * invDet,
    c02 * invDet, c12 * invDet, c22 * invDet,
  ];
}

/**
 * Applies a 3x3 homography matrix to a 2D point.
 */
export function applyHomography(H: Matrix3x3, p: Point2D): Point2D {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  const safeW = Math.abs(w) < 1e-9 ? 1e-9 : w;
  return {
    x: (H[0] * p.x + H[1] * p.y + H[2]) / safeW,
    y: (H[3] * p.x + H[4] * p.y + H[5]) / safeW,
  };
}

/**
 * Verifies that a 4-corner quad is convex with positive area (non-self-intersecting).
 */
export function isValidConvexQuad(corners: QuadCorners): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const p0 = corners[i];
    const p1 = corners[(i + 1) % 4];
    const p2 = corners[(i + 2) % 4];
    const cross = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
    if (Math.abs(cross) < 1e-3) return false;
    const currentSign = cross > 0 ? 1 : -1;
    if (sign === 0) sign = currentSign;
    else if (sign !== currentSign) return false;
  }
  return true;
}

/**
 * Default perspective-tilted A3 keyboard quad inside normalized viewport coordinates [0, 1].
 * Slightly trapezoidal to represent a tripod camera mounted above and behind the paper piano.
 */
export const DEFAULT_NORMALIZED_QUAD: QuadCorners = [
  { x: 0.085, y: 0.25 }, // ID 0: Top-Left
  { x: 0.915, y: 0.25 }, // ID 1: Top-Right
  { x: 0.955, y: 0.78 }, // ID 2: Bottom-Right
  { x: 0.045, y: 0.78 }, // ID 3: Bottom-Left
];
