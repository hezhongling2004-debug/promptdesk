import fs from 'node:fs';
import assert from 'node:assert/strict';
import { NtExecutable, NtExecutableResource } from 'pe-library';
import { Data, Resource } from 'resedit';

const [input, output, ico, version] = process.argv.slice(2);
const exe = NtExecutable.from(fs.readFileSync(input), { ignoreCert: true });
const resources = NtExecutableResource.from(exe);
const artwork = Data.IconFile.from(fs.readFileSync(ico)).icons.map(icon => icon.data);
const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
assert.ok(groups.length, '运行时缺少应用图标组');
for (const group of groups) {
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, artwork);
}
const versions = Resource.VersionInfo.fromEntries(resources.entries);
assert.ok(versions.length, '运行时缺少版本信息');
for (const info of versions) {
  for (const language of info.getAllLanguagesForStringValues()) {
    info.setFileVersion(version, language.lang);
    info.setProductVersion(version, language.lang);
    info.setStringValues(language, {
      ProductName: '提示词工作台', FileDescription: '提示词工作台', OriginalFilename: 'PromptDesk.exe',
      InternalName: 'PromptDesk', CompanyName: 'PromptDesk', LegalCopyright: 'PromptDesk contributors'
    });
  }
  info.outputToResourceEntries(resources.entries);
}
resources.outputResource(exe);
const binary = Buffer.from(exe.generate());
fs.writeFileSync(output, binary);
const check = NtExecutableResource.from(NtExecutable.from(binary)).entries;
for (const group of Resource.IconGroupEntry.fromEntries(check)) {
  assert.deepEqual(group.getIconItemsFromEntries(check).map(icon => Buffer.from(icon.bin)),
    artwork.map(icon => Buffer.from(icon.bin)), 'EXE 中的图标和工作台图标不一致');
}
