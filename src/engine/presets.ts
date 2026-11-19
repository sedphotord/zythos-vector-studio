export type PresetId =
  | 'logo'
  | 'illustration'
  | 'monochrome'
  | 'poster'
  | 'lineart'
  | 'recent';

export interface VectorizerParams {
  presetId: PresetId;
  colorCount: number; // 0 = automatic (detected from the artwork)
  curveSmoothing: number; // 0 to 100
  pathPrecision: number; // 1 (smooth/simple) to 10 (ultra detail)
  minArea: number; // 1 to 64 px
  cornerAngle: number; // 30 to 135 deg
  preBlur: number; // 0 to 4
  removeBg: boolean;
  antiGap: boolean;
  monochromeMode: boolean;
  sharedBoundaries?: boolean;
  neutralMetalTones?: boolean;
  /** Share fitted interfaces between touching fills of any colour (opt-in: on a 70-logo sheet it added ~9,700 nodes and raised the error). */
  generalSharedBoundaries?: boolean;
  /** Enforce equal radius, shared axes and even pitch across repeated circles (opt-in: it raised the error on a 70-logo sheet). */
  jointRepeats?: boolean;
  simplifyContours?: boolean;
  coverageRefinement?: boolean;
  localProcessing?: boolean;
}

export interface StudioPreset {
  id: PresetId;
  label: string;
  subtitle: string;
  params: Omit<VectorizerParams, 'presetId'>;
}

export const STUDIO_PRESETS: StudioPreset[] = [
  {
    id: 'logo',
    label: 'Logo Nítido',
    subtitle: 'Círculos reales, rectas y esquinas',
    params: {
      colorCount: 0,
      curveSmoothing: 70,
      pathPrecision: 8,
      minArea: 8,
      cornerAngle: 50,
      preBlur: 0,
      removeBg: true,
      antiGap: true,
      monochromeMode: false,
    },
  },
  {
    id: 'illustration',
    label: 'Ilustración Pro',
    subtitle: 'Alta fidelidad cromática OKLab',
    params: {
      colorCount: 16,
      curveSmoothing: 75,
      pathPrecision: 9,
      minArea: 5,
      cornerAngle: 60,
      preBlur: 1,
      removeBg: false,
      antiGap: true,
      monochromeMode: false,
    },
  },
  {
    id: 'monochrome',
    label: 'Tinta Monocromo',
    subtitle: 'Silueta y stencil de alto contraste',
    params: {
      colorCount: 2,
      curveSmoothing: 70,
      pathPrecision: 8,
      minArea: 8,
      cornerAngle: 50,
      preBlur: 0,
      removeBg: true,
      antiGap: false,
      monochromeMode: true,
    },
  },
  {
    id: 'poster',
    label: 'Póster Pop',
    subtitle: 'Paleta reducida y curvas fluidas',
    params: {
      colorCount: 6,
      curveSmoothing: 85,
      pathPrecision: 7,
      minArea: 12,
      cornerAngle: 65,
      preBlur: 1,
      removeBg: false,
      antiGap: true,
      monochromeMode: false,
    },
  },
  {
    id: 'lineart',
    label: 'Contorno Técnico',
    subtitle: 'Rectas exactas y detalle CAD',
    params: {
      colorCount: 4,
      curveSmoothing: 30,
      pathPrecision: 10,
      minArea: 4,
      cornerAngle: 40,
      preBlur: 0,
      removeBg: true,
      antiGap: false,
      monochromeMode: false,
    },
  },
  {
    id: 'recent',
    label: 'Versión reciente',
    subtitle: 'Motor alternativo',
    // Preserve the current illustration profile shown when the user requested
    // this option. The five established profiles use the prior engine.
    params: {
      colorCount: 16,
      curveSmoothing: 75,
      pathPrecision: 9,
      minArea: 5,
      cornerAngle: 60,
      preBlur: 1,
      removeBg: false,
      antiGap: true,
      monochromeMode: false,
    },
  },
];

export interface SampleArtwork {
  id: string;
  name: string;
  description: string;
  recommendedPreset: PresetId;
}

export const SAMPLE_ARTWORKS: SampleArtwork[] = [
  {
    id: 'hummingbird',
    name: 'Colibrí Prisma',
    description: 'Curvas orgánicas G1, círculo ocular y pico afilado',
    recommendedPreset: 'illustration',
  },
  {
    id: 'cupertino',
    name: 'Isotipo Cupertino',
    description: 'Círculos reales concéntricos y bordes rectos',
    recommendedPreset: 'logo',
  },
  {
    id: 'botanical',
    name: 'Botánica Zen',
    description: 'Círculo perfecto, siluetas suaves y huecos',
    recommendedPreset: 'logo',
  },
  {
    id: 'badge',
    name: 'Sello Tipográfico',
    description: 'Esquinas nítidas, rectas ortogonales y anillos',
    recommendedPreset: 'logo',
  },
];

/**
 * Renders crisp 512x512 raster sample artwork with solid clean colors and
 * well-defined geometry so real circles, sharp corners, straight edges, and
 * smooth G1 curves are reconstructed cleanly without artificial banding.
 */
export function generateSampleRaster(sampleId: string): HTMLCanvasElement {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (sampleId === 'hummingbird') {
    drawHummingbird(ctx);
  } else if (sampleId === 'cupertino') {
    drawCupertinoEmblem(ctx);
  } else if (sampleId === 'botanical') {
    drawBotanicalMonstera(ctx);
  } else {
    drawTypographicBadge(ctx);
  }

  return canvas;
}

function drawHummingbird(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 512, 512);

  // Soft studio disk
  ctx.fillStyle = '#EBF5FF';
  ctx.beginPath();
  ctx.arc(256, 256, 212, 0, Math.PI * 2);
  ctx.fill();

  // Back wing
  ctx.fillStyle = '#0A84FF';
  ctx.beginPath();
  ctx.moveTo(225, 225);
  ctx.bezierCurveTo(155, 115, 75, 95, 58, 128);
  ctx.bezierCurveTo(95, 180, 155, 220, 210, 250);
  ctx.closePath();
  ctx.fill();

  // Tail feathers
  ctx.fillStyle = '#3634A3';
  ctx.beginPath();
  ctx.moveTo(220, 315);
  ctx.bezierCurveTo(155, 365, 105, 425, 92, 455);
  ctx.bezierCurveTo(138, 438, 185, 392, 240, 345);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#5E5CE6';
  ctx.beginPath();
  ctx.moveTo(235, 325);
  ctx.bezierCurveTo(185, 385, 150, 445, 145, 472);
  ctx.bezierCurveTo(185, 442, 225, 392, 265, 340);
  ctx.closePath();
  ctx.fill();

  // Body (clean layered color blocks)
  ctx.fillStyle = '#00B8A9';
  ctx.beginPath();
  ctx.moveTo(295, 165);
  ctx.bezierCurveTo(345, 180, 345, 275, 275, 345);
  ctx.bezierCurveTo(235, 355, 198, 322, 212, 260);
  ctx.bezierCurveTo(226, 205, 252, 162, 295, 165);
  ctx.closePath();
  ctx.fill();

  // Breast highlight
  ctx.fillStyle = '#30D158';
  ctx.beginPath();
  ctx.moveTo(286, 178);
  ctx.bezierCurveTo(260, 212, 238, 268, 254, 326);
  ctx.bezierCurveTo(225, 312, 214, 272, 226, 226);
  ctx.bezierCurveTo(238, 188, 264, 172, 286, 178);
  ctx.closePath();
  ctx.fill();

  // Throat ruby highlight
  ctx.fillStyle = '#FF375F';
  ctx.beginPath();
  ctx.moveTo(312, 178);
  ctx.bezierCurveTo(338, 195, 338, 232, 312, 258);
  ctx.bezierCurveTo(292, 240, 290, 202, 312, 178);
  ctx.closePath();
  ctx.fill();

  // Front wing
  ctx.fillStyle = '#AF52DE';
  ctx.beginPath();
  ctx.moveTo(255, 222);
  ctx.bezierCurveTo(215, 115, 128, 52, 82, 72);
  ctx.bezierCurveTo(106, 145, 165, 218, 236, 256);
  ctx.closePath();
  ctx.fill();

  // Wing crest highlight
  ctx.fillStyle = '#FF2D55';
  ctx.beginPath();
  ctx.moveTo(238, 204);
  ctx.bezierCurveTo(202, 128, 134, 70, 92, 80);
  ctx.bezierCurveTo(132, 118, 186, 166, 226, 218);
  ctx.closePath();
  ctx.fill();

  // Head
  ctx.fillStyle = '#28CD41';
  ctx.beginPath();
  ctx.arc(312, 162, 34, 0, Math.PI * 2);
  ctx.fill();

  // Sharp Beak
  ctx.fillStyle = '#1D1D1F';
  ctx.beginPath();
  ctx.moveTo(338, 148);
  ctx.lineTo(448, 120);
  ctx.lineTo(342, 166);
  ctx.closePath();
  ctx.fill();

  // Eye (white ring + dark pupil)
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(320, 155, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1D1D1F';
  ctx.beginPath();
  ctx.arc(322, 155, 5, 0, Math.PI * 2);
  ctx.fill();
}

function drawCupertinoEmblem(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 512, 512);

  // Outer clean squircle badge with straight top/bottom/left/right sides
  ctx.fillStyle = '#1D1D1F';
  roundRect(ctx, 56, 56, 400, 400, 92);
  ctx.fill();

  // Concentric clean vector ring (solid Apple Blue, no gradient banding)
  ctx.fillStyle = '#007AFF';
  ctx.beginPath();
  ctx.arc(256, 256, 146, 0, Math.PI * 2);
  ctx.arc(256, 256, 92, 0, Math.PI * 2, true);
  ctx.fill();

  // Sharp horizontal/diagonal notch cutout
  ctx.fillStyle = '#1D1D1F';
  ctx.beginPath();
  ctx.moveTo(256, 256);
  ctx.lineTo(420, 212);
  ctx.lineTo(420, 286);
  ctx.closePath();
  ctx.fill();

  // Inner concentric circles
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(256, 256, 54, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#1D1D1F';
  ctx.beginPath();
  ctx.arc(256, 256, 24, 0, Math.PI * 2);
  ctx.fill();

  // Orbital accent dot (real circle)
  ctx.fillStyle = '#FF9500';
  ctx.beginPath();
  ctx.arc(376, 136, 26, 0, Math.PI * 2);
  ctx.fill();
}

function drawBotanicalMonstera(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 512, 512);

  // Warm sand circle (real circle)
  ctx.fillStyle = '#F5EFE6';
  ctx.beginPath();
  ctx.arc(256, 256, 198, 0, Math.PI * 2);
  ctx.fill();

  // Monstera leaf silhouette (solid clean green)
  ctx.fillStyle = '#229A5B';
  ctx.beginPath();
  ctx.moveTo(256, 78);
  ctx.bezierCurveTo(370, 86, 425, 192, 408, 305);
  ctx.bezierCurveTo(392, 385, 318, 426, 256, 405);
  ctx.bezierCurveTo(194, 426, 120, 385, 104, 305);
  ctx.bezierCurveTo(87, 192, 142, 86, 256, 78);
  ctx.closePath();
  ctx.fill();

  // Fenestration cutouts (holes inside the leaf)
  ctx.fillStyle = '#F5EFE6';
  const cuts: Array<[number, number, number, number, number]> = [
    [182, 178, 42, 16, -0.35],
    [168, 248, 52, 18, -0.2],
    [186, 318, 44, 15, -0.08],
    [330, 178, 42, 16, 0.35],
    [344, 248, 52, 18, 0.2],
    [326, 318, 44, 15, 0.08],
  ];

  for (const [cx, cy, rx, ry, rot] of cuts) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Stem & central rib
  ctx.fillStyle = '#0F5C36';
  ctx.beginPath();
  ctx.moveTo(249, 130);
  ctx.lineTo(263, 130);
  ctx.lineTo(268, 456);
  ctx.lineTo(244, 456);
  ctx.closePath();
  ctx.fill();
}

function drawTypographicBadge(ctx: CanvasRenderingContext2D): void {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 512, 512);

  // Outer star-seal polygon (sharp corners + straight edges)
  ctx.fillStyle = '#0066CC';
  ctx.beginPath();
  const spikes = 16;
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? 198 : 172;
    const angle = (i * Math.PI) / spikes;
    const x = 256 + Math.cos(angle) * r;
    const y = 256 + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();

  // Inner white ring (real circle)
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(256, 256, 142, 0, Math.PI * 2);
  ctx.fill();

  // Inner dark studio disk (real circle)
  ctx.fillStyle = '#1D1D1F';
  ctx.beginPath();
  ctx.arc(256, 256, 122, 0, Math.PI * 2);
  ctx.fill();

  // Sharp Z geometric monogram (strictly horizontal, vertical, and diagonal lines)
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.moveTo(190, 186);
  ctx.lineTo(322, 186);
  ctx.lineTo(322, 214);
  ctx.lineTo(232, 298);
  ctx.lineTo(322, 298);
  ctx.lineTo(322, 326);
  ctx.lineTo(190, 326);
  ctx.lineTo(190, 298);
  ctx.lineTo(280, 214);
  ctx.lineTo(190, 214);
  ctx.closePath();
  ctx.fill();

  // Accent corner diamond
  ctx.fillStyle = '#FF3B30';
  ctx.beginPath();
  ctx.moveTo(256, 146);
  ctx.lineTo(270, 160);
  ctx.lineTo(256, 174);
  ctx.lineTo(242, 160);
  ctx.closePath();
  ctx.fill();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
