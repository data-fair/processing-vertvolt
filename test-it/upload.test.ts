import { strict as assert } from 'node:assert'
import { after, it, describe } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { attachSourcesArchive, upload } from '../lib/execute.ts'

const log = {
  step: async () => {},
  task: async () => {},
  progress: async () => {},
  info: async () => {},
  debug: async () => {},
  warning: async () => {},
  error: async () => {}
}

const tmpDirs: string[] = []

const makeTmpDir = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vertvolt-upload-'))
  tmpDirs.push(dir)
  await writeFile(path.join(dir, 'vertvolt.csv'), '"nom_fournisseur"\n"test"\n')
  return dir
}

after(async () => {
  for (const dir of tmpDirs) await rm(dir, { recursive: true, force: true })
})

const runUpload = async (processingConfig: any) => {
  const calls: any[] = []
  const patches: any[] = []
  const axios = async (config: any) => {
    calls.push(config)
    return { data: { id: 'df-generated-id', title: 'VertVolt' } }
  }
  const patchConfig = async (patch: any) => { patches.push(patch) }
  await upload({ processingConfig, processingId: 'processing-1', tmpDir: await makeTmpDir(), axios, log, patchConfig } as any)
  return { calls, patches }
}

const getBody = (call: any) => {
  const raw = call.data._streams.find((s: any) => typeof s === 'string' && s.startsWith('{'))
  return raw ? JSON.parse(raw) : undefined
}

describe('VertVolt upload', () => {
  it('should let data-fair generate the id when creating a dataset', async () => {
    const { calls, patches } = await runUpload({
      datasetMode: 'create',
      dataset: { title: 'VertVolt' }
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].url, 'api/v1/datasets')
    const body = getBody(calls[0])
    assert.equal(body.title, 'VertVolt')
    assert.ok(body.schema.some((f: any) => f.key === 'typologie_offre'))
    assert.deepEqual(patches, [{ datasetMode: 'update', dataset: { id: 'df-generated-id', title: 'VertVolt' } }])
  })

  it('should upload to the configured dataset when updating', async () => {
    const { calls, patches } = await runUpload({
      datasetMode: 'update',
      dataset: { id: 'existing-dataset-id', title: 'VertVolt' }
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].url, 'api/v1/datasets/existing-dataset-id')
    const body = getBody(calls[0])
    assert.ok(body.schema.some((f: any) => f.key === 'typologie_offre'))
    assert.equal(body.title, undefined)
    assert.deepEqual(patches, [])
  })

  it('should attach a zip archive of xlsx sources to the dataset', async () => {
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'vertvolt-attach-'))
    tmpDirs.push(tmpDir)
    await writeFile(path.join(tmpDir, 'source.xlsx'), 'fake xlsx')
    const calls: any[] = []
    const axios = async (config: any) => {
      calls.push(config)
      if (config.method === 'POST') return { data: { name: 'vertvolt-sources.zip', size: 123, mimetype: 'application/zip', updatedAt: '2026-12-16T00:00:00.000Z' } }
      if (config.method === 'GET') return { data: { attachments: [{ name: 'existing.pdf', type: 'file' }] } }
      return { data: {} }
    }

    await attachSourcesArchive({ tmpDir, axios, log } as any, 'dataset-1')

    assert.equal(calls.length, 3)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].url, 'api/v1/datasets/dataset-1/metadata-attachments')
    assert.equal(calls[1].method, 'GET')
    assert.equal(calls[2].method, 'PATCH')
    assert.equal(calls[2].url, 'api/v1/datasets/dataset-1')
    const attachments = calls[2].data.attachments
    assert.deepEqual(attachments.map((a: any) => a.name), ['existing.pdf', 'vertvolt-sources.zip'])
    assert.equal(attachments[1].type, 'file')
    assert.equal(attachments[1].title, 'Fichiers sources VertVolt')
    assert.equal(attachments[1].includeInCatalogPublications, false)
  })

  it('should refuse to update without a dataset id', async () => {
    let called = false
    const axios = async () => {
      called = true
      return { data: {} }
    }

    await assert.rejects(
      upload({
        processingConfig: { datasetMode: 'update', dataset: {} },
        processingId: 'processing-1',
        tmpDir: await makeTmpDir(),
        axios,
        log,
        patchConfig: async () => {}
      } as any),
      /identifiant manquant/
    )
    assert.equal(called, false)
  })
})
