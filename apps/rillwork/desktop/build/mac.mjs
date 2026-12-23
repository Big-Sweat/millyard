/* The Mac program folder: Electron.app under our name, with our files, icon, file types and nothing it does not use.
   It is left unsigned here; mac.sh signs it ad hoc for a first test, sign-mac.sh signs it with a Developer ID. */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const x = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xml = (v, pad = '') =>
  typeof v === 'boolean'
    ? `${pad}<${v}/>`
    : typeof v === 'number'
      ? `${pad}<integer>${v}</integer>`
      : typeof v === 'string'
        ? `${pad}<string>${x(v)}</string>`
        : Array.isArray(v)
          ? `${pad}<array>\n${v.map(q => xml(q, pad + '\t')).join('\n')}\n${pad}</array>`
          : `${pad}<dict>\n${Object.keys(v)
              .map(k => `${pad}\t<key>${x(k)}</key>\n${xml(v[k], pad + '\t')}`)
              .join('\n')}\n${pad}</dict>`;
const plist = {
  read: f =>
    JSON.parse(
      execFileSync('python3', ['-I', '-c', 'import plistlib,json,sys;print(json.dumps(plistlib.load(open(sys.argv[1],"rb"))))', f], {
        encoding: 'utf8',
      }),
    ),
  write: (f, o) =>
    fs.writeFileSync(
      f,
      `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${xml(o)}\n</plist>\n`,
    ),
};
const OPENS = [
  ['Mesh', ['msh', 'cas']],
  ['STL surface', ['stl']],
  ['CAD part', ['step', 'stp', 'iges', 'igs', 'brep']],
];

export default async function ({ stage, icons, PKG, BUNDLE_ID, unzip, only, asar, program, beside, fuses, FUSES, say }) {
  unzip();
  const app = path.join(stage, 'Rillwork.app'),
    C = path.join(app, 'Contents'),
    F = path.join(C, 'Frameworks'),
    res = path.join(C, 'Resources');
  fs.renameSync(path.join(stage, 'Electron.app'), app);
  fs.renameSync(path.join(C, 'MacOS', 'Electron'), path.join(C, 'MacOS', 'Rillwork'));

  // the helpers carry the name too, so that Activity Monitor says Rillwork
  for (const h of fs.readdirSync(F).filter(n => /^Electron Helper.*\.app$/.test(n))) {
    const was = h.replace(/\.app$/, ''),
      now = was.replace('Electron', 'Rillwork'),
      dir = path.join(F, now + '.app'),
      info = path.join(dir, 'Contents', 'Info.plist');
    fs.renameSync(path.join(F, h), dir);
    fs.renameSync(path.join(dir, 'Contents', 'MacOS', was), path.join(dir, 'Contents', 'MacOS', now));
    plist.write(info, {
      ...plist.read(info),
      CFBundleExecutable: now,
      CFBundleName: now,
      CFBundleDisplayName: now,
      CFBundleIdentifier: BUNDLE_ID + '.helper',
      CFBundleShortVersionString: PKG.version,
      CFBundleVersion: PKG.version,
    });
  }

  const info = path.join(C, 'Info.plist'),
    P = plist.read(info);
  for (const k of Object.keys(P)) if (/UsageDescription$/.test(k) || ['NSAppTransportSecurity', 'ElectronAsarIntegrity'].includes(k)) delete P[k]; // no camera, no microphone, no network
  plist.write(info, {
    ...P,
    CFBundleName: 'Rillwork',
    CFBundleDisplayName: 'Rillwork',
    CFBundleExecutable: 'Rillwork',
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleIconFile: 'millrace.icns',
    CFBundleShortVersionString: PKG.version,
    CFBundleVersion: PKG.version,
    CFBundleDevelopmentRegion: 'en',
    LSApplicationCategoryType: 'public.app-category.productivity',
    NSHumanReadableCopyright: 'Contains Electron and Chromium; see Contents/Resources/licenses',
    CFBundleDocumentTypes: [
      {
        CFBundleTypeName: 'Rillwork case',
        CFBundleTypeRole: 'Editor',
        LSHandlerRank: 'Owner',
        LSItemContentTypes: [BUNDLE_ID + '.case'],
        CFBundleTypeIconFile: 'case.icns',
      },
      ...OPENS.map(([name, ext]) => ({
        CFBundleTypeName: name,
        CFBundleTypeRole: 'Viewer',
        LSHandlerRank: 'Alternate',
        CFBundleTypeExtensions: ext,
      })),
    ],
    UTExportedTypeDeclarations: [
      {
        UTTypeIdentifier: BUNDLE_ID + '.case',
        UTTypeDescription: 'Rillwork case',
        UTTypeConformsTo: ['public.data', 'public.content'],
        UTTypeIconFile: 'case.icns',
        UTTypeTagSpecification: { 'public.filename-extension': ['rillwork', 'millrace'] },
      },
    ],
  });

  fs.rmSync(path.join(res, 'default_app.asar'), { force: true });
  fs.rmSync(path.join(res, 'electron.icns'), { force: true });
  for (const f of ['millrace.icns', 'case.icns']) fs.copyFileSync(path.join(icons, f), path.join(res, f));
  const lang = dir =>
    fs
      .readdirSync(dir)
      .filter(n => /\.lproj$/.test(n) && n !== 'en.lproj')
      .forEach(n => fs.rmSync(path.join(dir, n), { recursive: true }));
  lang(res);
  lang(path.join(F, 'Electron Framework.framework', 'Versions', 'A', 'Resources'));
  fs.writeFileSync(path.join(res, 'app.asar'), asar(program()));
  beside(res);
  fs.renameSync(path.join(stage, 'LICENSE'), path.join(res, 'licenses', 'Electron-LICENSE.txt'));
  fs.renameSync(path.join(stage, 'LICENSES.chromium.html'), path.join(res, 'licenses', 'Chromium-LICENSES.html'));
  fuses(path.join(F, 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework'), FUSES);
  // headers are for people who build against Electron
  for (const n of fs.readdirSync(F))
    if (/\.framework$/.test(n))
      for (const h of ['Headers', 'PrivateHeaders', 'Modules'])
        for (const p of [path.join(F, n, h), path.join(F, n, 'Versions', 'A', h)]) fs.rmSync(p, { recursive: true, force: true });
  only(stage, /^Rillwork\.app$/);
  say('Needs macOS ' + P.LSMinimumSystemVersion + ' or later');
}
