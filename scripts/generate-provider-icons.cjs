const fs = require("node:fs/promises");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await window.loadURL("data:text/html,<html><body></body></html>");
  for (const provider of ["gitlab", "github"]) {
    const file = path.join(__dirname, "..", "src", "assets", provider);
    const svg = await fs.readFile(`${file}.svg`, "utf8");
    const source = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
    const png = await window.webContents.executeJavaScript(`(async () => {
      const image = new Image();
      image.src = ${JSON.stringify(source)};
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      canvas.getContext('2d').drawImage(image, 0, 0, 64, 64);
      return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    await fs.writeFile(`${file}.png`, Buffer.from(png, "base64"));
    console.log(`Generated src/assets/${provider}.png`);
  }
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
