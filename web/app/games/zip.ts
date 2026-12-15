// Opens a .zip in the browser, so a game can be uploaded as the one file most engines export. Only what a game
// export needs: stored and deflated entries. Passwords and zips over 4 GB are refused.

export type Packed = { path: string; size: number; open: () => Promise<Blob> }

const END = 0x06054b50
const ENTRY = 0x02014b50
const LOCAL = 0x04034b50

export async function readZip(file: File): Promise<Packed[]> {
  const tailSize = Math.min(file.size, 65557)
  const tail = new DataView(await file.slice(file.size - tailSize).arrayBuffer())
  let end = -1
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === END) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('not_a_zip')
  const count = tail.getUint16(end + 10, true)
  const listSize = tail.getUint32(end + 12, true)
  const listAt = tail.getUint32(end + 16, true)
  if (count === 0xffff || listSize === 0xffffffff || listAt === 0xffffffff) throw new Error('zip_too_big')
  if (listAt + listSize > file.size) throw new Error('not_a_zip')

  const list = new DataView(await file.slice(listAt, listAt + listSize).arrayBuffer())
  const names = new TextDecoder()
  const entries: Packed[] = []
  let at = 0
  for (let n = 0; n < count; n++) {
    if (at + 46 > list.byteLength || list.getUint32(at, true) !== ENTRY) throw new Error('not_a_zip')
    const flags = list.getUint16(at + 8, true)
    const method = list.getUint16(at + 10, true)
    const packedSize = list.getUint32(at + 20, true)
    const size = list.getUint32(at + 24, true)
    const nameLength = list.getUint16(at + 28, true)
    const extraLength = list.getUint16(at + 30, true)
    const commentLength = list.getUint16(at + 32, true)
    const localAt = list.getUint32(at + 42, true)
    const path = names.decode(new Uint8Array(list.buffer, at + 46, nameLength))
    at += 46 + nameLength + extraLength + commentLength
    if (path.endsWith('/')) continue // a folder
    if (flags & 1) throw new Error('zip_locked')
    if (packedSize === 0xffffffff || size === 0xffffffff || localAt === 0xffffffff) throw new Error('zip_too_big')
    if (method !== 0 && method !== 8) throw new Error('zip_kind')

    entries.push({
      path,
      size,
      open: async () => {
        const head = new DataView(await file.slice(localAt, localAt + 30).arrayBuffer())
        if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw new Error('not_a_zip')
        const dataAt = localAt + 30 + head.getUint16(26, true) + head.getUint16(28, true)
        const packed = file.slice(dataAt, dataAt + packedSize)
        if (method === 0) return packed
        const blob = await new Response(packed.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob()
        // a zip that unpacks to more than it said is not trusted
        if (blob.size !== size) throw new Error('not_a_zip')
        return blob
      },
    })
  }
  return entries
}
