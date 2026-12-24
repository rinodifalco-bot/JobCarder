/** Shrink a photo to at most 1600 px (or `max`) on its long side (phone photos are 4-12 MB), with an optional line of text stamped along the bottom. */
export async function shrinkPhoto(file: Blob, stamp?: string, max = 1600): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  if (stamp) {
    const bar = Math.max(24, Math.round(Math.max(c.width, c.height) * 0.04));
    g.fillStyle = 'rgba(0, 0, 0, .6)';
    g.fillRect(0, c.height - bar, c.width, bar);
    g.fillStyle = '#fff';
    g.font = `600 ${Math.round(bar * 0.55)}px sans-serif`;
    g.textBaseline = 'middle';
    g.fillText(stamp, 10, c.height - bar / 2, c.width - 20);
  }
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Could not read the photo'))), 'image/jpeg', 0.85));
}
