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

const makeRows = (header: any[], rows1: any[][], rows2: any[][], rows3: any[][], oldTemplate = false) => {
  const rows: any[][] = []
  for (let i = 0; i < 63; i++) rows.push([])
  rows[0] = ['Identité de l\'offre']
  rows[1] = [
    'Nom du fournisseur',
    'Nom de l\'offre',
    'Niveau de labélisation',
    'Situation de l\'offre vis-à-vis des contrôles',
    oldTemplate ? 'Recours ARENH par le fournisseur' : 'Typologie d\'offre',
    'Part des clients ayant souscrit à une offre labélisée',
    'Installation construite récemment sans soutien public',
    'Installation sous gouvernance partagée',
    'Taux moyen de couverture',
    'Part des clients de l\'offre ayant activé le suivi de consommation'
  ]
  rows[2] = ['Fournisseur', 'Offre', 'Niveau engagé', 'Déclaratif', oldTemplate ? 'Oui' : 'Offre pour les particuliers', 1, 0.25, 0.4, 0.8, 0.5]
  rows[3] = [null, 'https://example.fr/offre']
  rows[9] = header
  rows[30] = header
  rows[49] = header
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
  const rows = csv.trim().split('\n').map(line => line.split(',').map(v => v.replace(/^"|"$/g, '')))
  const header = rows[0]
  const fields = (row: string[]) => Object.fromEntries(header.map((key, i) => [key, row[i]]))
  return { rows, fields }
}

describe('VertVolt process', () => {
  it('reads percentages from the right panels of all blocks on the first visible sheet', async () => {
    const workbook = XLSX.utils.book_new()
    const hiddenSheet = XLSX.utils.aoa_to_sheet([['Note'], [], ['Données masquées']])
    const recapSheet = XLSX.utils.aoa_to_sheet(makeRows(
      [null, 'Vent', 'Solaire', 'Total', null, null, null, 'Vent', 'Solaire', 'Total'],
      [['Région A', 20, 80, 100, null, null, null, 12.5, 87.5, 100]],
      [['Région A', 10, 30, 40, null, null, null, 25, 75, 100]],
      [['Région A', 4, 6, 10, null, null, null, 40, 60, 100]]
    ))
    for (const col of ['F', 'G', 'H', 'I', 'J']) recapSheet[`${col}3`].z = '0.00%'
    XLSX.utils.book_append_sheet(workbook, hiddenSheet, 'Données masquées')
    XLSX.utils.book_append_sheet(workbook, recapSheet, 'Recap')
    workbook.Workbook = {
      Sheets: [
        { name: 'Données masquées', Hidden: 1 },
        { name: 'Recap', Hidden: 0 }
      ]
    }

    const { rows, fields } = await runProcess(workbook)
    assert.equal(rows.length, 3)

    const vent = fields(rows[1])
    assert.equal(vent.nom_fournisseur, 'Fournisseur')
    assert.equal(vent.region, 'Région A')
    assert.equal(vent.technologie, 'Vent')
    assert.equal(vent.Recours_ARENH_fournisseur, '')
    assert.equal(vent.clients_offre_labelisee, '1')
    assert.equal(vent.part_sans_soutien_public_offre, '0.25')
    assert.equal(vent.part_gouvernance_partagee_offre, '0.4')
    assert.equal(vent.couverture_demi_horaire_offre, '0.8')
    assert.equal(vent.part_suivi_consommation_offre, '0.5')
    assert.equal(vent.part_offre, '0.2')
    assert.equal(vent.part_sans_soutien_public, '0.25')
    assert.equal(vent.part_gouvernance_partagee, '0.4')

    const solaire = fields(rows[2])
    assert.equal(solaire.technologie, 'Solaire')
    assert.equal(solaire.part_offre, '0.8')
    assert.equal(solaire.part_sans_soutien_public, '0.75')
    assert.equal(solaire.part_gouvernance_partagee, '0.6')
  })

  it('computes percentages from MWh when there is no percentage panel', async () => {
    const workbook = XLSX.utils.book_new()
    const sheet = XLSX.utils.aoa_to_sheet(makeRows(
      [null, 'Vent', 'Solaire', 'Total'],
      [['Région A', 20, 80, 100]],
      [['Région A', 1, 3, 4]],
      [['Région A', 2, 6, 8]]
    ))
    XLSX.utils.book_append_sheet(workbook, sheet, 'Recap')

    const { rows, fields } = await runProcess(workbook)
    assert.equal(rows.length, 3)

    const vent = fields(rows[1])
    assert.equal(vent.part_offre, '0.2')
    assert.equal(vent.part_sans_soutien_public, '0.25')
    assert.equal(vent.part_gouvernance_partagee, '0.25')
    assert.equal(vent.part_sans_soutien_public_offre, '0.25')

    const solaire = fields(rows[2])
    assert.equal(solaire.part_offre, '0.8')
    assert.equal(solaire.part_sans_soutien_public, '0.75')
    assert.equal(solaire.part_gouvernance_partagee, '0.75')
  })

  it('handles an old single-panel template, its sheet layout, aliases and NA values', async () => {
    const workbook = XLSX.utils.book_new()
    const infoSheet = XLSX.utils.aoa_to_sheet([
      ['Informations générales'],
      ['Nom du fournisseur', 'Nom de l\'offre'],
      ['BCM Energy', 'Offre BCM']
    ])
    const oldTech = ['Mécanique/Hydraulique et Marine', 'Mécanique/Vent', 'Chaleur/Géothermique', 'Chaleur/Solaire', 'Renouvelable/Solide', 'Renouvelable/Solide/Bois/Sous-produits forestiers et déchets', 'Solide/Déchets ménagers/Biogène', 'Renouvelable/Gaz']
    const rows = makeRows(
      [null, ...oldTech, 'Total'],
      [['Région A', 10, 0, 0, 0, 0, 0, 0, 0, 10], ['Région B', 30, 0, 0, 0, 0, 0, 0, 0, 30]],
      [['Région A', 0, 0, 0, 0, 0, 0, 0, 0, 0], ['Région B', 0, 0, 0, 0, 0, 0, 0, 0, 0]],
      [['Région A', 0, 0, 0, 0, 0, 0, 0, 0, 0], ['Région B', 0, 0, 0, 0, 0, 0, 0, 0, 0]],
      true
    )
    rows[2][0] = 'BCM Energy'
    rows[2][1] = 'Offre BCM'
    rows[2][2] = 'Niveau engagé'
    rows[2][3] = 'Déclaratif'
    rows[2][4] = 'Oui'
    rows[2][6] = 'NA'
    rows[2][7] = 'NA'
    rows[2][8] = 'NA'
    rows[2][9] = 'NA'
    // Old ELMY template has no URL row: every following row is shifted up by one.
    rows.splice(3, 1)
    const sheet = XLSX.utils.aoa_to_sheet(rows)
    XLSX.utils.book_append_sheet(workbook, infoSheet, '1- Informations générales')
    XLSX.utils.book_append_sheet(workbook, sheet, '8 - Recap Transparence')

    const { rows: out, fields } = await runProcess(workbook)
    assert.equal(out.length, 17)

    const regionA = fields(out[1])
    assert.equal(regionA.nom_fournisseur, 'BCM Energy')
    assert.equal(regionA.url_offre, '')
    assert.equal(regionA.Recours_ARENH_fournisseur, 'Oui')
    assert.equal(regionA.part_sans_soutien_public_offre, '')
    assert.equal(regionA.technologie, 'Mécanique / Hydraulique et Marine')
    assert.equal(regionA.part_offre, '0.25')

    const regionB = fields(out[9])
    assert.equal(regionB.region, 'Région B')
    assert.equal(regionB.part_offre, '0.75')
  })
})
