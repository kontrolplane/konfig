// Resize an image File to a square data URL (center-cropped, cover), capped at
// `size` px. PNG output preserves transparency so the chosen background colour
// shows through transparent areas of the picture.
// todo: PNG bloats photo avatars vs jpeg; fine at 256px, but swap for object
// storage if avatars get large or numerous.
// A cap on what is handed to createImageBitmap. The *output* is capped at
// `size` px whatever comes in, but the decode is not: a 100-megapixel photo
// allocates roughly 400MB of bitmap before the crop ever runs, and on a phone
// that is the tab dying rather than an error anyone can read. 20MB of encoded
// image is far more than a 256px avatar can use.
const MAX_BYTES = 20 * 1024 * 1024

export async function fileToAvatarDataUrl(file: File, size = 256): Promise<string> {
  // `accept` on the file input is a filter on the picker, not a guarantee - a
  // drag, a paste, or a renamed file all reach here. An empty type is allowed
  // through rather than rejected: a real image with no extension reports '', and
  // createImageBitmap is the honest arbiter of whether bytes are an image.
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error(`${file.type} is not an image`)
  }
  if (file.size > MAX_BYTES) {
    throw new Error('that image is too large')
  }

  const bitmap = await createImageBitmap(file)
  try {
    // A zero-dimension bitmap - an SVG with no intrinsic size is how this
    // arrives - makes the cover scale Infinity and the draw dimensions NaN.
    // drawImage either throws on that or silently draws nothing, and the second
    // is worse: a blank square that uploaded successfully.
    if (!bitmap.width || !bitmap.height) throw new Error('that image has no dimensions')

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

// Pick black or white text for a hex background so initials stay readable.
//
// A colour this cannot read returns `inherit` rather than white. The value is
// `avatar_color` off the API - whatever was stored, on a user record the console
// did not validate - and the same string is handed to `backgroundColor` beside
// this call (UserAvatar, the account page). A value the browser cannot parse is
// ignored there, leaving the avatar on its `bg-muted` surface, so answering
// white put white initials on a light surface: invisible, and only in the light
// theme, which is the hardest kind of thing to notice. `inherit` keeps the
// token-driven foreground, which is readable on both surfaces by construction.
export function readableTextColor(hex: string): string {
  const rgb = parseHex(hex)
  if (!rgb) return 'inherit'

  const [r, g, b] = rgb
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luminance > 0.6 ? '#000000' : '#ffffff'
}

// #rgb, #rgba, #rrggbb and #rrggbbaa, with or without the hash. The shorthand
// was the miss: `#fff` is how every css-literate person writes white, and it
// fell into the old `length < 6` branch and came back as white on white. Alpha
// is parsed and then ignored, because the initials sit on the colour as painted
// and there is nothing here that knows what is behind it.
function parseHex(hex: string): [number, number, number] | undefined {
  const digits = hex.trim().replace(/^#/, '')
  const full =
    digits.length === 3 || digits.length === 4
      ? digits.replace(/./g, (digit) => digit + digit)
      : digits

  if (!/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(full)) return undefined

  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ]
}
