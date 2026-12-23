// Small JPEG files with only the details that a test needs. They hold no picture.

const bytesOf = (text: string) => new TextEncoder().encode(text);
const join = (parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));
const uint16 = (value: number) => Uint8Array.of(value >> 8, value & 0xff);

export function jpegSegment(marker: number, content: string | Uint8Array): Uint8Array {
  const data = typeof content === "string" ? bytesOf(content) : content;
  return join([Uint8Array.of(0xff, marker), uint16(data.length + 2), data]);
}

/** A photo file made of these bytes. jsdom cannot read a Blob, so the file answers a read itself. */
export function photoOf(bytes: Uint8Array, name = "photo.jpg", type = "image/jpeg"): File {
  const slice = (start?: number, end?: number) => ({ arrayBuffer: async () => bytes.slice(start, end).buffer });
  return Object.defineProperty(new File([bytes.slice()], name, { type }), "slice", { configurable: true, value: slice });
}

export function jpegFile(segments: Uint8Array[], name?: string): File {
  return photoOf(join([Uint8Array.of(0xff, 0xd8), ...segments, Uint8Array.of(0xff, 0xd9)]), name);
}

/** A JPEG with IPTC fields, by their number in record 2: 90 city, 92 street or building, 95 state, 101 country. */
export function iptcJpeg(fields: Record<number, string | Uint8Array>, name?: string): File {
  const block = join(
    Object.entries(fields).map(([field, value]) => {
      const data = typeof value === "string" ? bytesOf(value) : value;
      return join([Uint8Array.of(0x1c, 2, Number(field)), uint16(data.length), data]);
    }),
  );
  const resource = join([
    bytesOf("8BIM"),
    uint16(0x0404),
    Uint8Array.of(0, 0, 0, 0),
    uint16(block.length),
    block,
    new Uint8Array(block.length % 2),
  ]);
  return jpegFile([jpegSegment(0xed, join([bytesOf("Photoshop 3.0\0"), resource]))], name);
}

export function xmpJpeg(description: string): File {
  const xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${description}</rdf:RDF></x:xmpmeta>`;
  return jpegFile([jpegSegment(0xe1, `http://ns.adobe.com/xap/1.0/\0${xml}`)]);
}
