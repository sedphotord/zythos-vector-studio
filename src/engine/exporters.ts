import {
  buildSvgDocument,
  type VectorCommand,
  type VectorizationResult,
} from './vectorizer';

function parseHexToUnitRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = Number.parseInt(clean, 16);
  if (Number.isNaN(num)) return [0, 0, 0];
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

function parseHexToRgb255(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = Number.parseInt(clean, 16);
  if (Number.isNaN(num)) return [0, 0, 0];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function fmtNum(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(3).replace(/\.?0+$/, '');
}

export function exportToSvg(result: VectorizationResult, antiGap: boolean): string {
  return buildSvgDocument(result.stats.width, result.stats.height, result.layers, antiGap);
}

/**
 * Generates a pure, print-ready Vector PDF 1.4 document with exact byte xref offsets,
 * RGB fills, and even-odd path winding (f*).
 */
export function exportToPdf(result: VectorizationResult): string {
  const { width, height } = result.stats;
  const visibleLayers = result.layers.filter((l) => l.visible && l.commands.length > 0);

  const lines: string[] = [];
  for (const layer of visibleLayers) {
    const [r, g, b] = parseHexToUnitRgb(layer.hex);
    lines.push(`${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)} rg`);

    for (const cmd of layer.commands) {
      if (cmd.type === 'M') {
        lines.push(`${fmtNum(cmd.x)} ${fmtNum(height - cmd.y)} m`);
      } else if (cmd.type === 'L') {
        lines.push(`${fmtNum(cmd.x)} ${fmtNum(height - cmd.y)} l`);
      } else if (cmd.type === 'C') {
        lines.push(
          `${fmtNum(cmd.x1)} ${fmtNum(height - cmd.y1)} ${fmtNum(cmd.x2)} ${fmtNum(height - cmd.y2)} ${fmtNum(cmd.x)} ${fmtNum(height - cmd.y)} c`
        );
      } else {
        lines.push('h');
      }
    }
    lines.push('f*');
  }

  const streamContent = lines.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmtNum(width)} ${fmtNum(height)}] /Contents 4 0 R /Resources << >> >>\nendobj\n`,
    `4 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return pdf;
}

/**
 * Generates an Encapsulated PostScript (EPS 3.0) file ready for Illustrator,
 * CorelDRAW, and prepress workflows.
 */
export function exportToEps(result: VectorizationResult): string {
  const { width, height } = result.stats;
  const visibleLayers = result.layers.filter((l) => l.visible && l.commands.length > 0);

  const header = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    '%%Creator: Zythos Vector Studio',
    '%%Title: Zythos Vector Output',
    `%%BoundingBox: 0 0 ${Math.ceil(width)} ${Math.ceil(height)}`,
    `%%HiResBoundingBox: 0 0 ${fmtNum(width)} ${fmtNum(height)}`,
    '%%LanguageLevel: 2',
    '%%EndComments',
    '%%BeginProlog',
    '/M { moveto } bind def',
    '/L { lineto } bind def',
    '/C { curveto } bind def',
    '/Z { closepath } bind def',
    '%%EndProlog',
    'gsave',
  ];

  const body: string[] = [];
  for (const layer of visibleLayers) {
    const [r, g, b] = parseHexToUnitRgb(layer.hex);
    body.push(`${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)} setrgbcolor`);
    body.push('newpath');

    for (const cmd of layer.commands) {
      if (cmd.type === 'M') {
        body.push(`${fmtNum(cmd.x)} ${fmtNum(height - cmd.y)} M`);
      } else if (cmd.type === 'L') {
        body.push(`${fmtNum(cmd.x)} ${fmtNum(height - cmd.y)} L`);
      } else if (cmd.type === 'C') {
        body.push(
          `${fmtNum(cmd.x1)} ${fmtNum(height - cmd.y1)} ${fmtNum(cmd.x2)} ${fmtNum(height - cmd.y2)} ${fmtNum(cmd.x)} ${fmtNum(height - cmd.y)} C`
        );
      } else {
        body.push('Z');
      }
    }
    body.push('eofill');
  }

  return [...header, ...body, 'grestore', 'showpage', '%%EOF', ''].join('\n');
}

// AutoCAD basic ACI palette lookup for clean DXF layer colors
const ACI_PALETTE: Array<[number, number, number, number]> = [
  [1, 255, 0, 0],
  [2, 255, 255, 0],
  [3, 0, 255, 0],
  [4, 0, 255, 255],
  [5, 0, 0, 255],
  [6, 255, 0, 255],
  [7, 29, 29, 31],
  [8, 128, 128, 128],
  [9, 192, 192, 192],
  [30, 255, 127, 0],
  [140, 0, 127, 255],
  [210, 191, 0, 255],
];

function nearestAciColor(hex: string): number {
  const [r, g, b] = parseHexToRgb255(hex);
  let bestAci = 7;
  let bestDist = Infinity;
  for (const [aci, cr, cg, cb] of ACI_PALETTE) {
    const d = (r - cr) * (r - cr) + (g - cg) * (g - cg) + (b - cb) * (b - cb);
    if (d < bestDist) {
      bestDist = d;
      bestAci = aci;
    }
  }
  return bestAci;
}

function splitSubpathsToPolylines(
  commands: VectorCommand[],
  height: number
): Array<Array<{ x: number; y: number }>> {
  const polylines: Array<Array<{ x: number; y: number }>> = [];
  let current: Array<{ x: number; y: number }> = [];
  let currX = 0;
  let currY = 0;

  for (const cmd of commands) {
    if (cmd.type === 'M') {
      if (current.length >= 3) polylines.push(current);
      currX = cmd.x;
      currY = cmd.y;
      current = [{ x: currX, y: height - currY }];
    } else if (cmd.type === 'L') {
      currX = cmd.x;
      currY = cmd.y;
      current.push({ x: currX, y: height - currY });
    } else if (cmd.type === 'C') {
      const steps = 12;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const mt = 1 - t;
        const px =
          mt * mt * mt * currX +
          3 * mt * mt * t * cmd.x1 +
          3 * mt * t * t * cmd.x2 +
          t * t * t * cmd.x;
        const py =
          mt * mt * mt * currY +
          3 * mt * mt * t * cmd.y1 +
          3 * mt * t * t * cmd.y2 +
          t * t * t * cmd.y;
        current.push({ x: px, y: height - py });
      }
      currX = cmd.x;
      currY = cmd.y;
    } else if (cmd.type === 'Z') {
      if (current.length >= 3) {
        // Avoid duplicating closing vertex if identical to start vertex
        const first = current[0];
        const last = current[current.length - 1];
        if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-3 && current.length > 3) {
          current.pop();
        }
        polylines.push(current);
      }
      current = [];
    }
  }

  if (current.length >= 3) polylines.push(current);
  return polylines;
}

/**
 * Generates an AutoCAD DXF (AC1015) drawing containing native CIRCLE entities
 * for detected real circles and closed LWPOLYLINE entities for all other contours.
 */
export function exportToDxf(result: VectorizationResult): string {
  const { width, height } = result.stats;
  const visibleLayers = result.layers.filter((l) => l.visible);

  const out: string[] = [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$ACADVER',
    '1',
    'AC1015',
    '9',
    '$EXTMIN',
    '10',
    '0.0',
    '20',
    '0.0',
    '30',
    '0.0',
    '9',
    '$EXTMAX',
    '10',
    fmtNum(width),
    '20',
    fmtNum(height),
    '30',
    '0.0',
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'TABLES',
    '0',
    'TABLE',
    '2',
    'LAYER',
    '70',
    String(visibleLayers.length + 1),
    '0',
    'LAYER',
    '2',
    '0',
    '70',
    '0',
    '62',
    '7',
    '6',
    'CONTINUOUS',
  ];

  for (const layer of visibleLayers) {
    out.push(
      '0',
      'LAYER',
      '2',
      layer.id.toUpperCase(),
      '70',
      '0',
      '62',
      String(nearestAciColor(layer.hex)),
      '6',
      'CONTINUOUS'
    );
  }

  out.push('0', 'ENDTAB', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');

  for (const layer of visibleLayers) {
    const layerName = layer.id.toUpperCase();

    // Emit native CAD CIRCLE entities for real detected circles
    for (const circle of layer.circles) {
      out.push(
        '0',
        'CIRCLE',
        '8',
        layerName,
        '10',
        fmtNum(circle.cx),
        '20',
        fmtNum(height - circle.cy),
        '30',
        '0.0',
        '40',
        fmtNum(circle.r)
      );
    }

    // Emit closed LWPOLYLINE entities for all non-circle contours
    const polylines = splitSubpathsToPolylines(layer.nonCircleCommands, height);
    for (const poly of polylines) {
      out.push(
        '0',
        'LWPOLYLINE',
        '8',
        layerName,
        '90',
        String(poly.length),
        '70',
        '1'
      );
      for (const pt of poly) {
        out.push('10', fmtNum(pt.x), '20', fmtNum(pt.y));
      }
    }
  }

  out.push('0', 'ENDSEC', '0', 'EOF', '');
  return out.join('\n');
}
