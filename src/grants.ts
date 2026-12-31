import { loadSheetSources } from './sheet/index.js'
import { loadJsdocSources } from './jsdoc/engine.js'
import { loadPythonSources } from './python/index.js'
import { loadCollections } from './raster/collection.js'
import { loadPeerSources } from './peer/index.js'
import { loadWasmSources } from './wasm/index.js'
import { bindings } from './filter/profile.js'
import { loadNativeSources } from './native/index.js'
import { loadDatasets } from './dataset/index.js'
import type { Capability } from './capability.js'
import { authorizedTools, type Policy } from './catalog.js'
import { restrict } from './team/contract.js'

// File-backed providers resolve the explicitly approved local paths once per
// session. Role policies only retain paths needed by their assigned manifests.
export async function resolveGrants(policy: Policy) {
  const profiles = policy.allowFilter ?? []
  const filters = await bindings(profiles)
  const native = await loadNativeSources(policy.allowNative ?? [])
  const datasets = await loadDatasets(policy.allowDataset ?? [])
  const sheet = await loadSheetSources(policy.allowSheet)
  const sheetPaths = new Map([...sheet].map(([id, v]) => [id, v.file]))
  const jsdoc = await loadJsdocSources(policy.allowJsdoc)
  const jsdocPaths = new Map([...jsdoc].map(([id, v]) => [id, v.file]))
  const python = await loadPythonSources(policy.allowPython ?? [])
  const pythonPaths = new Map([...python].map(([id, v]) => [id, v.file]))
  const images = await loadCollections(policy.allowImages ?? [])
  const imagePaths = new Map([...images].map(([id, v]) => [id, v.file]))
  const peers = await loadPeerSources(policy.allowPeer ?? [])
  const peerPaths = new Map([...peers].map(([id, v]) => [id, v.file]))
  const wasm = await loadWasmSources(policy.allowWasm ?? [])
  const wasmPaths = new Map([...wasm].map(([id, v]) => [id, v.file]))
  const profilePaths = new Map([...filters.keys()].map((id, i) => [id, profiles[i]!]))
  const nativePaths = new Map([...native].map(([id, v]) => [id, v.file]))
  const datasetPaths = new Map([...datasets].map(([id, v]) => [id, v.file]))
  const authorize = (tools: Capability[], only = policy.only) =>
    authorizedTools(
      tools,
      { ...policy, only },
      filters,
      native,
      datasets,
      wasm,
      peers,
      images,
      python,
      jsdoc,
      sheet,
    )
  const scope = (tools: Capability[]) =>
    restrict(
      tools,
      policy,
      profilePaths,
      nativePaths,
      datasetPaths,
      wasmPaths,
      peerPaths,
      imagePaths,
      pythonPaths,
      jsdocPaths,
      sheetPaths,
    )
  return {
    authorize,
    scope,
    filters,
    native,
    datasets,
    profilePaths,
    nativePaths,
    datasetPaths,
    wasm,
    wasmPaths,
    peers,
    peerPaths,
    images,
    imagePaths,
    python,
    pythonPaths,
    jsdoc,
    jsdocPaths,
    sheet,
    sheetPaths,
  }
}
