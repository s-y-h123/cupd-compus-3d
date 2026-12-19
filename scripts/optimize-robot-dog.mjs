import { readFile, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { draco, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';

const root = fileURLToPath(new URL('../', import.meta.url));
const input = path.resolve(process.argv[2] ?? path.join(root, 'assets/robot-dog-source.glb'));
const output = path.resolve(process.argv[3] ?? path.join(root, 'public/models/cupb/robot-dog.glb'));

// These four source groups each hold one part per leg. The gait builder attaches
// the first two parts to a hip pivot and the last two to a knee pivot.
const sourceGroups = new Map([
  ['大腿外', 'roboDogLegShellParts'],
  ['大腿', 'roboDogLegThighParts'],
  ['小腿', 'roboDogLegShinParts'],
  ['脚掌', 'roboDogLegFootParts'],
]);

const io = new NodeIO()
  .registerExtensions([KHRDracoMeshCompression])
  .registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(),
    'draco3d.encoder': await draco3d.createEncoderModule(),
  });

const document = await io.read(input);
const rootNode = document.getRoot();
const before = measure(rootNode);

for (const [sourceName, stableName] of sourceGroups) {
  const group = rootNode.listNodes().find(node => node.getName() === sourceName);
  if (!group) throw new Error(`机器狗源文件缺少腿组：${sourceName}`);
  if (group.listChildren().length !== 4) throw new Error(`机器狗腿组 ${sourceName} 应包含四个部件`);
  group.setName(stableName);
}

await document.transform(
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0.03, error: 0.02 }),
  prune(),
);
const after = measure(rootNode);
await document.transform(draco({ encodeSpeed: 5, decodeSpeed: 5 }));
await io.write(output, document);
const { size: sourceBytes } = await stat(input);
const { size: outputBytes } = await stat(output);

const summary = {
  source: path.relative(root, input).replaceAll('\\', '/'),
  output: path.relative(root, output).replaceAll('\\', '/'),
  sourceBytes,
  outputBytes,
  reduction: Number((1 - outputBytes / sourceBytes).toFixed(4)),
  before,
  after,
  settings: { simplificationRatio: 0.03, simplificationError: 0.02, draco: true },
  sha256: await sha256(output),
};
await writeFile(new URL('../public/models/cupb/robot-dog-optimization.json', import.meta.url), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));

function measure(rootNode) {
  let triangles = 0;
  let vertices = 0;
  let primitives = 0;
  for (const mesh of rootNode.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      primitives++;
      triangles += (primitive.getIndices()?.getCount() ?? primitive.getAttribute('POSITION').getCount()) / 3;
      vertices += primitive.getAttribute('POSITION').getCount();
    }
  }
  return {
    triangles,
    vertices,
    primitives,
    meshes: rootNode.listMeshes().length,
    materials: rootNode.listMaterials().length,
  };
}

async function sha256(file) {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(await readFile(file)).digest('hex');
}
