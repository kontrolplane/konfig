// Resize an image File to a square data URL (center-cropped, cover), capped at
// `size` px. PNG output preserves transparency so the chosen background colour
// shows through transparent areas of the picture.
// todo: PNG bloats photo avatars vs jpeg; fine at 256px, but swap for object
// storage if avatars get large or numerous.
export async function fileToAvatarDataUrl(file: File, size = 256): Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas 2d context unavailable')

    const scale = Math.max(size / bitmap.width, size / bitmap.height)
    const w = bitmap.width * scale
    const h = bitmap.height * scale
    ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h)
    return canvas.toDataURL('image/png')
  } finally {
    bitmap.close()
  }
}

// Pick one of the two inks for text over a hex background so initials stay
// readable. Cream on a dark swatch, navy on a light one - the console's palette
// is a duotone and has no white or black in it, so the pure #fff/#000 this used
// to return were the only two off-palette colours the interface painted.
// Kept in step with src/brand/tokens.json (color.navy, color.cream).
const INK = '#14325C'
const PAPER = '#F4E8C1'

export function readableTextColor(hex: string): string {
  const h = hex.replace('#', '')
  if (h.length < 6) return PAPER
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luminance > 0.6 ? INK : PAPER
}
