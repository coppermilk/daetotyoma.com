/**
 * Image metadata without dependencies: what the file holds (GPS, camera, XMP, IPTC) and how to remove it without
 * re-encoding.
 * JPEG: the segments before the start of scan (SOS) are read one by one; APP1 Exif is parsed as TIFF (IFD0 and the
 * Exif/GPS pointers), APP1 XMP, APP13 (Photoshop/IPTC) and COM comments count as metadata. strip() keeps the compressed
 * data as is (no quality loss), the ICC color profile (APP2) and APP0/APP14, and from Exif only the rotation
 * (Orientation) if it is not 1: otherwise sharp would turn the photo differently on the site. PNG and WebP: the
 * eXIf / EXIF chunk and XMP are checked.
 * Used by scripts/photos-clean.mjs (npm run photos:clean) and tests/photos.test.mjs.
 */

const TAG_ORIENTATION = 0x0112;
const TAG_EXIF_IFD = 0x8769;
const TAG_GPS_IFD = 0x8825;
const CAMERA_TAGS = new Map([
  [0x010f, "Make"],
  [0x0110, "Model"],
  [0x013b, "Artist"],
  [0x8298, "Copyright"],
]);
const EXIF_CAMERA_TAGS = new Map([
  [0xa431, "BodySerialNumber"],
  [0xa434, "LensModel"],
  [0x9003, "DateTimeOriginal"],
  [0xa430, "CameraOwnerName"],
]);

const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
const isPng = (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47;
const isWebp = (b) => b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";

/** JPEG segments before SOS: [{ marker, start, end, data }] (data without the marker and length), rest — the SOS offset. */
function jpegSegments(b) {
  const segs = [];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) throw new Error(`JPEG: нет маркера на смещении ${i}`);
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    } // placeholder
    if (marker === 0xda) return { segs, rest: i };
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      segs.push({ marker, start: i, end: i + 2, data: Buffer.alloc(0) });
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    segs.push({ marker, start: i, end: i + 2 + len, data: b.subarray(i + 4, i + 2 + len) });
    i += 2 + len;
  }
  return { segs, rest: b.length };
}

/** TIFF from APP1 Exif → { orientation, gps, camera: [tag names] }. */
function readTiff(t) {
  const le = t.toString("latin1", 0, 2) === "II";
  const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  const out = { orientation: null, gps: false, camera: [] };
  const ifd = (off, names, onEntry) => {
    if (!off || off + 2 > t.length) return;
    const n = u16(off);
    for (let k = 0; k < n; k++) {
      const e = off + 2 + k * 12;
      if (e + 12 > t.length) return;
      const tag = u16(e);
      if (names.has(tag)) out.camera.push(names.get(tag));
      onEntry?.(tag, e);
    }
  };
  ifd(u32(4), CAMERA_TAGS, (tag, e) => {
    if (tag === TAG_ORIENTATION) out.orientation = u16(e + 8);
    if (tag === TAG_GPS_IFD) {
      const g = u32(e + 8);
      out.gps = g > 0 && g + 2 <= t.length && u16(g) > 0;
    }
    if (tag === TAG_EXIF_IFD) ifd(u32(e + 8), EXIF_CAMERA_TAGS);
  });
  return out;
}

const EXIF_HEAD = Buffer.from("Exif\0\0", "latin1");
const XMP_HEAD = Buffer.from("http://ns.adobe.com/xap/1.0/", "latin1");

/** What personal data the image holds: { format, gps, camera: [...], xmp, iptc, comment, orientation }. */
export function imageMeta(b) {
  const out = { format: "other", gps: false, camera: [], xmp: false, iptc: false, comment: false, orientation: null };
  if (isJpeg(b)) {
    out.format = "jpeg";
    for (const s of jpegSegments(b).segs) {
      if (s.marker === 0xe1 && s.data.subarray(0, 6).equals(EXIF_HEAD)) {
        const t = readTiff(s.data.subarray(6));
        out.gps ||= t.gps;
        out.camera.push(...t.camera);
        out.orientation ??= t.orientation;
      } else if (s.marker === 0xe1 && s.data.subarray(0, XMP_HEAD.length).equals(XMP_HEAD)) out.xmp = true;
      else if (s.marker === 0xed) out.iptc = true;
      else if (s.marker === 0xfe) out.comment = true;
    }
  } else if (isPng(b)) {
    out.format = "png";
    for (let i = 8; i + 8 <= b.length;) {
      const len = b.readUInt32BE(i),
        type = b.toString("latin1", i + 4, i + 8);
      if (type === "eXIf") {
        const t = readTiff(b.subarray(i + 8, i + 8 + len));
        out.gps ||= t.gps;
        out.camera.push(...t.camera);
      }
      if (
        (type === "iTXt" || type === "tEXt") &&
        b.toString("latin1", i + 8, i + 8 + Math.min(len, 40)).startsWith("XML:com.adobe.xmp")
      )
        out.xmp = true;
      i += 12 + len;
    }
  } else if (isWebp(b)) {
    out.format = "webp";
    for (let i = 12; i + 8 <= b.length;) {
      const type = b.toString("latin1", i, i + 4),
        len = b.readUInt32LE(i + 4);
      if (type === "EXIF") {
        let t = b.subarray(i + 8, i + 8 + len);
        if (t.subarray(0, 6).equals(EXIF_HEAD)) t = t.subarray(6);
        const r = readTiff(t);
        out.gps ||= r.gps;
        out.camera.push(...r.camera);
      }
      if (type === "XMP ") out.xmp = true;
      i += 8 + len + (len & 1);
    }
  }
  return out;
}

/** Whether the image holds what must not get into the repository: GPS, camera, XMP, IPTC, a comment. */
export const hasPrivateMeta = (m) => m.gps || m.camera.length > 0 || m.xmp || m.iptc || m.comment;

/** A minimal APP1 Exif with only the rotation (big-endian TIFF, one tag). */
function orientationApp1(value) {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(TAG_ORIENTATION, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(value, 18);
  tiff.writeUInt32BE(0, 22);
  const body = Buffer.concat([EXIF_HEAD, tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** JPEG without metadata: compressed data, ICC and APP0/APP14 the same, from Exif only rotation 2…8. Not JPEG → null. */
export function stripJpeg(b) {
  if (!isJpeg(b)) return null;
  const { segs, rest } = jpegSegments(b);
  const orientation = imageMeta(b).orientation;
  const parts = [b.subarray(0, 2)];
  let placed = false;
  for (const s of segs) {
    const meta = s.marker === 0xe1 || s.marker === 0xed || s.marker === 0xfe;
    if (meta) continue;
    parts.push(b.subarray(s.start, s.end));
    if (!placed && s.marker === 0xe0 && orientation >= 2 && orientation <= 8) {
      parts.push(orientationApp1(orientation));
      placed = true;
    }
  }
  if (!placed && orientation >= 2 && orientation <= 8) parts.splice(1, 0, orientationApp1(orientation));
  parts.push(b.subarray(rest));
  return Buffer.concat(parts);
}
