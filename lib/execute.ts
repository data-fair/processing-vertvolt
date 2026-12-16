import type { ProcessingContext } from '@data-fair/lib-common-types/processings.js'
import type { ProcessingConfig } from '#types/processingConfig/index.ts'

import { open } from 'node:fs/promises'
import { promisify } from 'node:util'
import path from 'node:path'
import fs from 'fs-extra'
import FormData from 'form-data'
import AdmZip from 'adm-zip'
import { downloadFile, listFiles, type SftpCredentials } from './fetch-utils.ts'
import datasetSchema from './dataset-schema.ts'
import process from './process.ts'

/**
 * Main processing execution function.
 * Downloads VertVolt files from SFTP, processes XLSX files, and uploads to Data Fair.
 */
export const run = async (context: ProcessingContext<ProcessingConfig>): Promise<void> => {
  await context.log.step('Démarrage du traitement VertVolt')

  await download(context)      // Download files from SFTP
  await process(context)   // Process XLSX files to CSV

  // Audit temporaire : archive des sources attachée au JDD privé (à retirer ensuite).
  if (context.processingConfig.datasetMode === 'update') await attachSources(context)

  // Upload to Data Fair (unless skipUpload is true)
  if (!context.processingConfig.skipUpload) await upload(context)
  else await context.log.info('Upload ignoré (skipUpload = true)')
}

const SOURCES_ARCHIVE = 'vertvolt-sources.zip'

const attachSources = async ({ processingConfig, tmpDir, axios, log }: ProcessingContext<ProcessingConfig>): Promise<void> => {
  const datasetId = processingConfig.dataset?.id
  if (!datasetId) {
    await log.warning('Pas d\'identifiant de jeu de données : archive des sources ignorée')
    return
  }
  const files = (await fs.readdir(tmpDir)).filter(f => /\.xlsx$/i.test(f))
  if (!files.length) {
    await log.warning('Aucun fichier XLSX à archiver')
    return
  }

  await log.step('Archivage temporaire des sources XLSX')
  const zipPath = path.join(tmpDir, SOURCES_ARCHIVE)
  const zip = new AdmZip()
  for (const file of files) zip.addLocalFile(path.join(tmpDir, file))
  await fs.writeFile(zipPath, zip.toBuffer())

  const formData = new FormData()
  formData.append('attachment', fs.createReadStream(zipPath), { filename: SOURCES_ARCHIVE })
  const contentLength = await promisify(formData.getLength.bind(formData))()
  const datasetHref = `api/v1/datasets/${datasetId}`
  const response = await axios({
    method: 'POST',
    url: `${datasetHref}/metadata-attachments`,
    data: formData,
    maxContentLength: Infinity,
    maxBodyLength: Infinity,
    headers: { ...formData.getHeaders(), 'Content-Length': contentLength }
  })

  const name = response.data?.name ?? SOURCES_ARCHIVE
  const dataset = (await axios({ method: 'GET', url: datasetHref })).data
  const attachments = (dataset.attachments ?? []).filter((a: { name?: string }) => a.name !== name)
  attachments.push({
    ...response.data,
    type: 'file',
    name,
    title: 'Sources XLSX VertVolt (audit temporaire)',
    includeInCatalogPublications: false
  })
  await axios({ method: 'PATCH', url: datasetHref, data: { attachments } })
  await fs.remove(zipPath)
  await log.info(`Archive des sources jointe au jeu de données : ${name} (${files.length} fichier(s))`)
}

const download = async ({ processingConfig, secrets, tmpDir, log }: ProcessingContext<ProcessingConfig>): Promise<void> => {
  const config = processingConfig
  if (!config.url) throw new Error('L\'URL du serveur SFTP doit être fournie dans la configuration du traitement')

  const parsed = new URL(config.url)
  const credentials: SftpCredentials = {
    username: config.username
  }

  if (config.connectionKey.key === 'password') {
    credentials.password = secrets?.password ?? config.connectionKey.password
  } else if (config.connectionKey.key === 'sshKey') {
    credentials.privateKey = secrets?.sshKey ?? config.connectionKey.sshKey
  }

  const protocol = parsed.protocol.replace(':', '').toUpperCase()
  await log.step(`Téléchargement des fichiers depuis le serveur ${protocol}`)
  await log.info(`URL : ${config.url}`)

  await log.info(`Récupération de la liste des fichiers dans le répertoire ${parsed.pathname}`)

  const fileNames = await listFiles(config.url, credentials)

  await log.info(`${fileNames.length} fichier(s) trouvé(s)`)

  for (const file of fileNames) {
    const filePath = path.join(tmpDir, file)
    const exists = await fs.access(filePath).then(() => true).catch(() => false)

    if (!exists) {
      const fileUrl = new URL(config.url)
      fileUrl.pathname = path.posix.join(parsed.pathname, file)
      await log.info('Téléchargement du fichier ' + fileUrl.pathname)
      // creating empty file before streaming seems to fix some weird bugs with NFS
      await fs.writeFile(filePath + '.tmp', '')
      await downloadFile(fileUrl.toString(), credentials, filePath + '.tmp')

      // Try to prevent weird bug with NFS by forcing syncing file before reading it
      const fd = await open(filePath + '.tmp', 'r')
      await fd.sync()
      await fd.close()
      await fs.rename(filePath + '.tmp', filePath)
    } else {
      await log.debug('Lecture du fichier précédemment téléchargé ' + file)
    }
  }
}

export const upload = async ({ processingConfig, processingId, tmpDir, axios, log, patchConfig }: ProcessingContext<ProcessingConfig>): Promise<void> => {
  const isUpdate = processingConfig.datasetMode === 'update'
  const datasetId = processingConfig.dataset?.id

  if (isUpdate && !datasetId) {
    throw new Error('Aucun jeu de données à mettre à jour : identifiant manquant dans la configuration.')
  }

  await log.step(isUpdate ? 'Mise à jour du jeu de données' : 'Création du jeu de données')

  const filePath = path.join(tmpDir, 'vertvolt.csv')
  const formData = new FormData()
  formData.append('dataset', fs.createReadStream(filePath))

  if (!isUpdate) {
    const body = {
      title: processingConfig.dataset?.title || `VertVolt - ${new Date().toISOString()}`,
      schema: datasetSchema,
      extras: { processingId }
    }
    formData.append('body', JSON.stringify(body))
  }

  const contentLength = await promisify(formData.getLength.bind(formData))()

  const res = await axios({
    method: 'POST',
    url: isUpdate ? `api/v1/datasets/${datasetId}` : 'api/v1/datasets',
    data: formData,
    headers: { ...formData.getHeaders(), 'Content-Length': contentLength }
  })

  const { id, title } = res.data
  await log.info(isUpdate
    ? `Jeu de donnée mis à jour, id="${id}", title="${title}"`
    : `Jeu de donnée créé, id="${id}", title="${title}"`
  )

  if (!isUpdate) {
    await patchConfig({ datasetMode: 'update', dataset: { id, title } })
  }
}
