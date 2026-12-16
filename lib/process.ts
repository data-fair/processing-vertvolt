import type { ProcessingContext } from '@data-fair/lib-common-types/processings.js'

import XLSX from 'xlsx'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { EOL } from 'node:os'
import datasetSchema from './dataset-schema.ts'

type BlockPanel = {
  pctOffset: number
  totalIdx: number
}

const blockPanel = (header: any[], technosCount: number): BlockPanel => {
  const totalIdx = header.indexOf('Total')
  const pctTotalIdx = totalIdx > 0 ? header.indexOf('Total', totalIdx + 1) : -1
  return { pctOffset: pctTotalIdx > 0 ? pctTotalIdx - technosCount : -1, totalIdx }
}

const toShare = (row: any[], block: BlockPanel, technosCount: number, i: number): any => {
  const pctValue = block.pctOffset >= 0 ? row[block.pctOffset + i] : undefined
  if (pctValue !== undefined && pctValue !== null) return Number(pctValue) / 100
  const value = Number(row[i + 1]) || 0
  let total = Number(row[block.totalIdx])
  if (block.totalIdx <= 0 || !Number.isFinite(total) || total === 0) {
    total = 0
    for (let j = 0; j < technosCount; j++) total += Number(row[j + 1]) || 0
  }
  return total ? value / total : 0
}

export default async ({ tmpDir, log }: ProcessingContext): Promise<void> => {
  await log.step('Traitement des fichiers')

  const files = await fs.readdir(tmpDir)
  const outFile = await fs.open(path.join(tmpDir, 'vertvolt.csv'), 'w')
  await outFile.write(datasetSchema.map(f => `"${f.key}"`).join(',') + EOL)

  for (const file of files.filter(f => f !== 'vertvolt.csv')) {
    await log.info('Traitement du fichier : ' + file)
    const workbook = XLSX.readFile(path.join(tmpDir, file))
    // Prend le premier onglet visible : certains classeurs commencent par des onglets masqués.
    const sheetName = workbook.Workbook?.Sheets?.find(s => !s.Hidden && s.name)?.name ?? workbook.SheetNames[0]
    const worksheet = workbook.Sheets[sheetName]
    const data = XLSX.utils.sheet_to_json<any[]>(worksheet, { header: 1 }).slice(2)
    const infos = data.shift()
    if (!infos) {
      await log.warning(`Fichier ${file} ignoré : pas de données d'information`)
      continue
    }
    const base = {
      nom_fournisseur: infos[0],
      nom_offre: infos[1],
      url_offre: data[0]?.[1],
      niveau_labelisation: infos[2],
      statut_offre: infos[3],
      Recours_ARENH_fournisseur: infos[4],
      clients_offre_labelisee: infos[5],
      part_sans_soutien_public_offre: infos[6],
      part_gouvernance_partagee_offre: infos[7],
      couverture_demi_horaire_offre: infos[8],
      part_suivi_consommation_offre: infos[9]
    }
    // Bloc 1 : part_offre
    data.splice(0, 6)
    const header1 = data.shift() || []
    const totalIdx = header1.indexOf('Total')
    const technos: string[] = totalIdx > 0 ? header1.slice(1, totalIdx) : header1.slice(1, -1)
    const panel1 = blockPanel(header1, technos.length)
    const block1 = data.splice(0, 13)
    // Bloc 2 : part_sans_soutien_public
    data.splice(0, 7)
    const header2 = data.shift() || []
    const panel2 = blockPanel(header2, technos.length)
    const block2 = data.splice(0, 13)
    // Bloc 3 : part_gouvernance_partagee
    data.splice(0, 5)
    const header3 = data.shift() || []
    const panel3 = blockPanel(header3, technos.length)
    const block3 = data.splice(0, 13)

    // Les 3 blocs alignent toujours les 13 mêmes régions dans le même ordre.
    // On indexe par position pour résister aux variations de libellé entre blocs
    // (un fichier ENGIE 2024 contient une annotation parasite sur le nom de région
    // du bloc 1 qui n'est pas reprise dans les blocs 2 et 3).
    const mwh: Record<string, Record<string, any>> = {}
    for (let r = 0; r < block1.length; r++) {
      const regRow1 = block1[r]
      const region = regRow1?.[0]
      if (!region) continue
      mwh[region] = {}
      const regRow2 = block2[r] || []
      const regRow3 = block3[r] || []
      for (let i = 0; i < technos.length; i++) {
        mwh[region][technos[i]] = {
          part_offre: toShare(regRow1, panel1, technos.length, i),
          part_sans_soutien_public: toShare(regRow2, panel2, technos.length, i),
          part_gouvernance_partagee: toShare(regRow3, panel3, technos.length, i)
        }
      }
    }

    for (const [region, technosMap] of Object.entries(mwh)) {
      for (const [technologie, values] of Object.entries(technosMap)) {
        const fields: Record<string, any> = {
          region,
          technologie,
          ...values,
          ...base
        }
        await outFile.write(datasetSchema.map(f => (fields[f.key] !== null && fields[f.key] !== undefined) ? `"${String(fields[f.key])}"` : '').join(',') + EOL)
      }
    }
  }
  await outFile.close()
}
