import { strict as assert } from 'node:assert'
import { after, it, describe } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import XLSX from 'xlsx'
import process from '../lib/process.ts'

const log = {
  step: async () => {},
  info: async () => {},
  warning: async () => {},
  debug: async () => {},
  error: async () => {}
}

const tmpDirs: string[] = []

after(async () => {
  for (const dir of tmpDirs) await rm(dir, { recursive: true, force: true })
})

const makeRows = (header: any[], rows1: any[][], rows2: any[][], rows3: any[][]) => {
  const rows: any[][] = []
  for (let i = 0; i < 63; i++) rows.push([])
  rows[0] = ['Titre']
  rows[1] = ['Sous-titre']
  rows[2] = ['Fournisseur', 'Offre', 'Très engagé', 'Déclaratif', 'Oui', 1, 0.16, 0.36, 0.79, 0.36]
  rows[3] = [null, 'https://example.fr/offre']
  rows[9] = header
  for (let i = 0; i < 13; i++) rows[10 + i] = rows1[i] || []
  for (let i = 0; i < 13; i++) rows[31 + i] = rows2[i] || []
  for (let i = 0; i < 13; i++) rows[50 + i] = rows3[i] || []
  return rows
}

const runProcess = async (workbook: XLSX.WorkBook) => {
  const tmpDir = await mkdtemp(path.join(tmpdir(), 'vertvolt-process-'))
  tmpDirs.push(tmpDir)
  XLSX.writeFile(workbook, path.join(tmpDir, 'test.xlsx'))
  await process({ tmpDir, log } as any)
  const csv = await readFile(path.join(tmpDir, 'vertvolt.csv'), 'utf8')
  return csv.trim().split('\n').map(line => line.split(',').map(v => v.replace(/^"|"$/g, '')))
}

describe('VertVolt process', () => {
  it('reads part_offre from the percentage panel of the first visible sheet', async () => {
    const workbook = XLSX.utils.book_new()
    const hiddenSheet = XLSX.utils.aoa_to_sheet([['Note'], [], ['Données masquées']])
    const recapSheet = XLSX.utils.aoa_to_sheet(makeRows(
      [null, 'Vent', 'Solaire', 'Total', null, null, null, 'Vent', 'Solaire', 'Total'],
      [['Région A', 100, 200, 300, null, null, null, 10.5, 21.5, 32]],
      [['Région A', 1, 2, 3]],
      [['Région A', 4, 5, 6]]
    ))
    XLSX.utils.book_append_sheet(workbook, hiddenSheet, 'Données masquées')
    XLSX.utils.book_append_sheet(workbook, recapSheet, 'Recap')
    workbook.Workbook = {
      Sheets: [
        { name: 'Données masquées', Hidden: 1 },
        { name: 'Recap', Hidden: 0 }
      ]
    }

    const rows = await runProcess(workbook)
    assert.equal(rows.length, 3)
    const header = rows[0]
    const fields = (row: string[]) => Object.fromEntries(header.map((key, i) => [key, row[i]]))

    const vent = fields(rows[1])
    assert.equal(vent.nom_fournisseur, 'Fournisseur')
    assert.equal(vent.region, 'Région A')
    assert.equal(vent.technologie, 'Vent')
    assert.equal(vent.part_offre, '10.5')
    assert.equal(vent.part_sans_soutien_public, '1')
    assert.equal(vent.part_gouvernance_partagee, '4')

    const solaire = fields(rows[2])
    assert.equal(solaire.technologie, 'Solaire')
    assert.equal(solaire.part_offre, '21.5')
    assert.equal(solaire.part_sans_soutien_public, '2')
    assert.equal(solaire.part_gouvernance_partagee, '5')
  })

  it('keeps reading the only panel when there is no percentage panel', async () => {
    const workbook = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet(makeRows(
      [null, 'Vent', 'Solaire', 'Total'],
      [['Région A', 10, 20, 30]],
      [['Région A', 1, 2, 3]],
      [['Région A', 4, 5, 6]]
    ))
    XLSX.utils.book_append_sheet(workbook, sheet, 'Recap')

    const rows = await runProcess(workbook)
    assert.equal(rows.length, 3)
    const header = rows[0]
    const fields = (row: string[]) => Object.fromEntries(header.map((key, i) => [key, row[i]]))
    assert.equal(fields(rows[1]).part_offre, '10')
    assert.equal(fields(rows[2]).part_offre, '20')
  })
})
