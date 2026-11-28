// Helper run once inside Electron after npm install to render official assets/favicon.svg
// into crisp 256x256 icon.png, 32x32 tray.png, and multi-resolution icon.ico.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

function buildIcoFromPngs(pngBuffers) {
  // ICO header: 6 bytes, Directory entry: 16 bytes * N
  const headerSize = 6 + pngBuffers.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type: 1 = ICO
  header.writeUInt16LE(pngBuffers.length, 4);

  let offset = headerSize;
  const parts = [header];

  pngBuffers.forEach((item, idx) => {
    const entryOffset = 6 + idx * 16;
    const dim = item.size >= 256 ? 0 : item.size;
    header.writeUInt8(dim, entryOffset + 0); // Width
    header.writeUInt8(dim, entryOffset + 1); // Height
    header.writeUInt8(0, entryOffset + 2); // Color count
    header.writeUInt8(0, entryOffset + 3); // Reserved
    header.writeUInt16LE(1, entryOffset + 4); // Color planes
    header.writeUInt16LE(32, entryOffset + 6); // Bits per pixel
    header.writeUInt32LE(item.buf.length, entryOffset + 8); // Size
    header.writeUInt32LE(offset, entryOffset + 12); // Offset
    offset += item.buf.length;
    parts.push(item.buf);
  });

  return Buffer.concat(parts);
}

app.whenReady().then(async () => {
  const assetsDir = __dirname;
  const svgRaw = fs.readFileSync(path.join(assetsDir, 'favicon.svg'), 'utf8');
  const svgB64 = Buffer.from(svgRaw, 'utf8').toString('base64');

  const win = new BrowserWindow({
    width: 300,
    height: 300,
    show: false,
    webPreferences: { offscreen: true }
  });

  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
    <!DOCTYPE html>
    <html><body style="margin:0;background:transparent;">
    <script>
      window.renderSvgSize = (b64, size) => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = size;
          c.height = size;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, size, size);
          resolve(c.toDataURL('image/png'));
        };
        img.onerror = reject;
        img.src = 'data:image/svg+xml;base64,' + b64;
      });
    </script>
    </body></html>
  `));

  async function renderPng(size) {
    const dataUrl = await win.webContents.executeJavaScript(`window.renderSvgSize("${svgB64}", ${size})`);
    return Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
  }

  const sizes = [256, 64, 48, 32, 16];
  const rendered = [];
  for (const s of sizes) {
    rendered.push({ size: s, buf: await renderPng(s) });
  }

  fs.writeFileSync(path.join(assetsDir, 'icon.png'), rendered.find(x => x.size === 256).buf);
  fs.writeFileSync(path.join(assetsDir, 'tray.png'), rendered.find(x => x.size === 32).buf);
  fs.writeFileSync(path.join(assetsDir, 'icon.ico'), buildIcoFromPngs(rendered));

  console.log('Generated crisp PNG & multi-res ICO assets from favicon.svg!');
  app.quit();
});
