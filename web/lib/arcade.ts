// Uploading games to the Monteworks Arcade: the numbers and names the upload page and the admin page share.
// The database enforces all of these again (supabase/migrations/20261214000600_arcade_uploads.sql); here they
// only let the page say what is wrong before anything is sent.

// Where uploaded games are served from (the Arcade's games server). The same address as arcade_host() in the
// database.
export const ARCADE_GAMES_HOST = 'https://arcade-games.solodev3000.workers.dev'
export const ARCADE_SITE = 'https://arcade.monteworks.com'
export const ARCADE_BUCKET = 'arcade-uploads'

export const MAX_FILES = 500
export const MAX_FILE_BYTES = 50 * 1024 * 1024
export const MAX_GAME_BYTES = 250 * 1024 * 1024
export const MAX_PICTURE_BYTES = 2 * 1024 * 1024

// The kinds of file a game may be made of.
export const GAME_FILE_KINDS = [
  'html', 'js', 'mjs', 'css', 'json', 'wasm', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif', 'ico', 'mp3', 'ogg',
  'wav', 'm4a', 'mp4', 'webm', 'woff', 'woff2', 'ttf', 'otf', 'txt', 'xml', 'csv', 'glb', 'gltf', 'bin', 'data', 'pck',
  'ktx2', 'basis', 'atlas', 'fnt', 'unityweb', 'mem', 'symbols', 'br', 'gz',
]
// Left out without a word: they are never part of the game itself.
export const SKIPPED_FILE_KINDS = ['md', 'map', 'log', 'meta']

// One path part: plain letters and numbers, not starting with a dot.
export const FILE_PART = /^[A-Za-z0-9_][A-Za-z0-9._ ()@+-]*$/

// A game the way a frame may run it: scripts and mouse capture, nothing kept in the browser, no pop-ups.
export const GAME_SANDBOX = 'allow-scripts allow-pointer-lock'

export function megabytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}
