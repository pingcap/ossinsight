const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;

export async function readPng(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Renderer returned an empty response');
  let length = 0;
  const chunks: Buffer[] = [];
  try {
    if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'image/png') {
      throw new Error('Renderer did not return a PNG');
    }
    if (Number(response.headers.get('content-length')) > limit) throw new Error('Snapshot byte limit exceeded');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error('Snapshot byte limit exceeded');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const png = Buffer.concat(chunks, length);
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Renderer returned an invalid PNG');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 8192 || width * height > MAX_IMAGE_PIXELS) {
    throw new Error('Image dimensions exceed the widget limit');
  }
  return png;
}
