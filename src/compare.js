// Runs in a page of Last Good Take's own. Both pictures are made small first, so that only what an eye would notice is left.
async function difference(one, two) {
  const [a, b] = await Promise.all([one, two].map(async (data) => createImageBitmap(await (await fetch(data)).blob())))
  if (a.width !== b.width || Math.abs(a.height - b.height) > 2) return 1
  const [width, height] = [Math.round(a.width / 4), Math.round(a.height / 4)]
  const [left, right] = [a, b].map((picture) => {
    const context = new OffscreenCanvas(width, height).getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(picture, 0, 0, width, height)
    return context.getImageData(0, 0, width, height).data
  })
  let changed = 0
  let tinted = 0
  for (let i = 0; i < left.length; i += 4) {
    const apart = Math.max(Math.abs(left[i] - right[i]), Math.abs(left[i + 1] - right[i + 1]), Math.abs(left[i + 2] - right[i + 2]))
    if (apart > 20) changed += 1
    if (apart > 6) tinted += 1
  }
  // A small change of colour shows only when much of the page has it.
  if (tinted > left.length / 4 / 20) return 1
  return changed / (left.length / 4)
}

const NOTICED = 0.0002

/** Whether a person would call two WebP pictures the same. */
export async function looksSame(camera, one, two) {
  if (one.equals(two)) return true
  const [a, b] = [one, two].map((picture) => JSON.stringify(`data:image/webp;base64,${picture.toString('base64')}`))
  return camera.page('<!doctype html>', async ({ evaluate }) => (await evaluate(`(${difference})(${a}, ${b})`)) < NOTICED)
}
