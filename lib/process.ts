import type { ProcessingContext } from '@data-fair/lib-common-types/processings.js'

import XLSX from 'xlsx'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { EOL } from 'node:os'
import datasetSchema from './dataset-schema.ts'

const TECHNO_ALIASES: Record<string, string> = {
  'Mécanique/Hydraulique et Marine': 'Mécanique / Hydraulique et Marine',
  'Mécanique/Vent': 'Mécanique / Vent',
  'Chaleur/Géothermique': 'Chaleur / Géothermique',
  'Chaleur/Solaire': 'Chaleur / Solaire',
  'Renouvelable/Solide': 'Renouvelable / Solide',
  'Renouvelable/Solide/Bois/Sous-produits forestiers et déchets': 'Renouvelable /Solide / Bois / Sous-produits forestiers et déchets',
  'Solide/Déchets ménagers/Biogène': 'Solide / Déchets ménagers / Biogène',
  'Renouvelable/Gaz': 'Renouvelable / Gaz'
}

type Block = {
  grandTotal: number
  regions: any[][]
}

const toNumber = (value: any): number => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

const cleanNumeric = (value: any): any => {
  if (typeof value === 'string' && /^(na|n\/a|-)$/i.test(value.trim())) return null
  return value ?? null
}

const isTableHeader = (row: any[]): boolean => {
  if (!Array.isArray(row)) return false
  const totalIdx = row.indexOf('Total')
  if (totalIdx <= 1) return false
  return row.slice(1, totalIdx).some(v => typeof v === 'string' && v.trim().length > 0)
}

const parseBlock = (rows: any[][], headerIdx: number, technosCount: number): Block => {
  const regions: any[][] = []
  for (let r = headerIdx + 1; r < rows.length && regions.length < 13; r++) {
    const row = rows[r]
    if (!row || isTableHeader(row)) break
    if (row[0] === 'Total') break
    if (row[0]) regions.push(row)
  }
  let grandTotal = 0
  for (const row of regions) {
    for (let i = 0; i < technosCount; i++) grandTotal += toNumber(row[i + 1])
  }
  return { grandTotal, regions }
}

const toShare = (row: any[], block: Block, i: number): number => {
  return block.grandTotal ? toNumber(row[i + 1]) / block.grandTotal : 0
}

const findRecapRows = (workbook: XLSX.WorkBook): any[][] | null => {
  const meta = workbook.Workbook?.Sheets
  const sheetNames = meta?.length
    ? meta.filter(s => !s.Hidden && s.name).map(s => s.name as string)
    : workbook.SheetNames
  for (const name of sheetNames) {
    const worksheet = workbook.Sheets[name]
    if (!worksheet) continue
    const rows = XLSX.utils.sheet_to_json<any[]>(worksheet, { header: 1, defval: null })
    if (rows.some(r => r?.[0] === 'Nom du fournisseur') && rows.some(isTableHeader)) return rows
  }
  return null
}

export default async ({ tmpDir, log }: ProcessingContext): Promise<void> => {
  await log.step('Traitement des fichiers')

  const files = await fs.readdir(tmpDir)
  const outFile = await fs.open(path.join(tmpDir, 'vertvolt.csv'), 'w')
  await outFile.write(datasetSchema.map(f => `"${f.key}"`).join(',') + EOL)

  for (const file of files.filter(f => f !== 'vertvolt.csv')) {
    await log.info('Traitement du fichier : ' + file)
    const workbook = XLSX.readFile(path.join(tmpDir, file))
    const rows = findRecapRows(workbook)
    if (!rows) {
      await log.warning(`Fichier ${file} ignoré : onglet Recap introuvable`)
      continue
    }
    const infoHeaderIdx = rows.findIndex(r => r?.[0] === 'Nom du fournisseur')
    const info = rows[infoHeaderIdx + 1]
    if (!info) {
      await log.warning(`Fichier ${file} ignoré : pas de données d'information`)
      continue
    }

    const headerRow = rows[infoHeaderIdx]
    const oldTemplate = String(headerRow[4] ?? '').toLowerCase().includes('recours arenh')
    const base = {
      nom_fournisseur: info[0],
      nom_offre: info[1],
      url_offre: rows[infoHeaderIdx + 2]?.[1] ?? null,
      niveau_labelisation: info[2],
      statut_offre: info[3],
      Recours_ARENH_fournisseur: oldTemplate ? cleanNumeric(info[4]) : null,
      clients_offre_labelisee: cleanNumeric(info[5]),
      part_sans_soutien_public_offre: cleanNumeric(info[6]),
      part_gouvernance_partagee_offre: cleanNumeric(info[7]),
      couverture_demi_horaire_offre: cleanNumeric(info[8]),
      part_suivi_consommation_offre: cleanNumeric(info[9])
    }

    const tableHeaders = rows.map((r, i) => isTableHeader(r) ? i : -1).filter(i => i >= 0)
    if (tableHeaders.length < 3) {
      await log.warning(`Fichier ${file} ignoré : ${tableHeaders.length} tableau(x) trouvé(s) au lieu de 3`)
      continue
    }
    const firstHeader = rows[tableHeaders[0]]
    const totalIdx = firstHeader.indexOf('Total')
    const rawTechnos: string[] = totalIdx > 0 ? firstHeader.slice(1, totalIdx) : firstHeader.slice(1, -1)
    const technos = rawTechnos.map(t => TECHNO_ALIASES[t] ?? t)
    const blocks = tableHeaders.slice(0, 3).map(hi => parseBlock(rows, hi, technos.length))
    const [block1, block2, block3] = blocks

    // Les 3 blocs alignent toujours les 13 mêmes régions dans le même ordre.
    // On indexe par position pour résister aux variations de libellé entre blocs
    // (un fichier ENGIE 2024 contient une annotation parasite sur le nom de région
    // du bloc 1 qui n'est pas reprise dans les blocs 2 et 3).
    for (let r = 0; r < block1.regions.length; r++) {
      const regRow1 = block1.regions[r]
      const region = regRow1?.[0]
      if (!region) continue
      const regRow2 = block2.regions[r] || []
      const regRow3 = block3.regions[r] || []
      for (let i = 0; i < technos.length; i++) {
        const fields: Record<string, any> = {
          region,
          technologie: technos[i],
          part_offre: toShare(regRow1, block1, i),
          part_sans_soutien_public: toShare(regRow2, block2, i),
          part_gouvernance_partagee: toShare(regRow3, block3, i),
          ...base
        }
        await outFile.write(datasetSchema.map(f => (fields[f.key] !== null && fields[f.key] !== undefined) ? `"${String(fields[f.key])}"` : '').join(',') + EOL)
      }
    }
  }
  await outFile.close()
}
