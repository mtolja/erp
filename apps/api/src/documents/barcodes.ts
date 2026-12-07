import bwipjs from 'bwip-js';

/**
 * Renders payment codes as PNG images for the PDF.
 *
 * HUB3 (Croatian Banking Association, "2D barkod" recommendation): PDF417, error correction level 4,
 * 9 data columns, binary compaction, UTF-8 data. Printed 58 mm wide, rows 3x the module width.
 * EPC QR (EPC069-12): QR code, error correction M, UTF-8.
 * bwip-js turns the text into UTF-8 bytes itself (binarytext is off), which is what both need.
 */
export async function hub3Png(payload: string): Promise<Buffer> {
  return bwipjs.toBuffer({
    bcid: 'pdf417',
    text: payload,
    eclevel: 4,
    columns: 9,
    // Module 2 px wide and rows 6 px high gives the 3:1 row-height ratio the recommendation asks for.
    scale: 2,
    rowmult: 3,
    paddingwidth: 4,
    paddingheight: 4,
  } as bwipjs.RenderOptions);
}

export async function epcQrPng(payload: string): Promise<Buffer> {
  return bwipjs.toBuffer({ bcid: 'qrcode', text: payload, eclevel: 'M', scale: 4, paddingwidth: 4, paddingheight: 4 } as bwipjs.RenderOptions);
}

export function pngDataUrl(png: Buffer, mediaType = 'image/png'): string {
  return `data:${mediaType};base64,${png.toString('base64')}`;
}
