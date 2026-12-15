const express = require('express');
const router = express.Router();
const db = require('../../db');
const { validar } = require('../utils/updateAutorizados');
const { temColuna } = require('../utils/schemaCache');
const { chavePrivada, assinarPacote } = require('../utils/assinaturaUpdate');

const NAO_AUTORIZADO = 'Servidor não autorizado.';
const ID_UPDATE_RE = /^\d{4}-\d{2}-\d{2}-\d{3}$/;

// POST /api/updates/check
// Called by student servers - NO auth required
router.post('/check', async (req, res) => {
  const { email, chave, last_update_id } = req.body || {};

  if (typeof email !== 'string' || !email || typeof chave !== 'string' || !chave) {
    return res.status(400).json({ authorized: false, message: 'Falta o e-mail ou a chave de acesso deste servidor (UPDATE_ACCESS_KEY no .env).' });
  }

  try {
    const result = await validar(email, chave);
    if (!result.valid) {
      return res.json({ authorized: false, message: NAO_AUTORIZADO });
    }

    const [updates] = await db.execute(
      'SELECT id, descricao, changelog, criado_em FROM updates WHERE id > ? ORDER BY id ASC',
      [last_update_id || '']
    );

    res.json({ authorized: true, updates });
  } catch (err) {
    console.error('updateCheck /check error:', err);
    res.status(500).json({ authorized: false, message: 'Erro ao consultar atualizações' });
  }
});

// POST /api/updates/download/:updateId
// Called by student servers - NO auth required
router.post('/download/:updateId', async (req, res) => {
  const { updateId } = req.params;
  const { email, chave } = req.body || {};

  if (typeof email !== 'string' || !email || typeof chave !== 'string' || !chave) {
    return res.status(400).json({ authorized: false, message: 'Falta o e-mail ou a chave de acesso deste servidor (UPDATE_ACCESS_KEY no .env).' });
  }
  if (!ID_UPDATE_RE.test(String(updateId))) {
    return res.status(400).json({ message: 'ID de atualizacao invalido' });
  }

  try {
    const result = await validar(email, chave);
    if (!result.valid) {
      return res.status(403).json({ authorized: false, message: NAO_AUTORIZADO });
    }

    const [[update]] = await db.execute(
      'SELECT id, descricao FROM updates WHERE id = ?',
      [updateId]
    );
    if (!update) {
      return res.status(404).json({ message: 'Update nao encontrado' });
    }

    const colEncoding = (await temColuna('update_files', 'encoding')) ? ', encoding' : '';
    const [files] = await db.execute(
      `SELECT file_path AS path, file_content AS content, action${colEncoding} FROM update_files WHERE update_id = ? ORDER BY id ASC`,
      [updateId]
    );
    const [migrations] = await db.execute(
      'SELECT sql_content AS `sql`, ordem FROM update_migrations WHERE update_id = ? ORDER BY ordem ASC',
      [updateId]
    );

    // Assina o pacote (UPDATE_SIGNING_KEY no .env do mestre): quem recebe confere antes de gravar qualquer coisa.
    // O resumo e' feito sobre o que realmente trafega (ida e volta por JSON).
    const pacote = JSON.parse(JSON.stringify({ files, migrations }));
    const privada = chavePrivada();
    const assinatura = privada ? assinarPacote(update.id, pacote.files, pacote.migrations, privada) : undefined;
    if (!privada) console.warn('[updates] UPDATE_SIGNING_KEY nao configurada: pacote enviado SEM assinatura');

    res.json({ id: update.id, descricao: update.descricao, files: pacote.files, migrations: pacote.migrations, assinatura });
  } catch (err) {
    console.error('updateCheck /download error:', err);
    res.status(500).json({ message: 'Erro ao baixar atualização' });
  }
});

module.exports = router;
