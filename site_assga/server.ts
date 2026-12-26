import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import multer from 'multer';
import cookieSession from 'cookie-session';
import { GoogleGenAI } from '@google/genai';
import {
  assgaConfig,
  associados,
  carteirinhas,
  mensalidades,
  membrosDiretoria,
  modalidades,
  eventos,
  capitulosEstatuto,
  noticias,
  momentosAssga,
  contatos,
  voluntarios,
  parceirosApoiadores,
  historiaConteudo,
  comprovantesPix,
  identidadeVisualItens,
  Associado,
  Mensalidade
} from './src/data.js';
import {
  isCloudPersistenceEnabled,
  loadCloudSnapshot,
  saveCloudImage,
  saveCloudSnapshot,
} from './src/cloudStore.js';
import { ADMIN_PASSWORD, isValidAdminPassword } from './adminAuth.js';

const app = express();
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
const appDir = path.dirname(fileURLToPath(import.meta.url));
const dataStorePath = process.env.VERCEL
  ? '/tmp/assga-data.json'
  : path.join(appDir, 'data', 'assga-data.json');
let cloudRevision = 0;
let persistenceQueue = Promise.resolve();
const uploadDir = process.env.VERCEL
  ? '/tmp/assga-uploads'
  : path.join(appDir, 'public', 'imagens', 'uploads');

const memoryDataStore = new Map<string, unknown>([
  ['config', assgaConfig],
  ['noticias', noticias],
  ['eventos', eventos],
  ['diretoria', membrosDiretoria],
  ['estatuto', capitulosEstatuto],
  ['historia', historiaConteudo],
  ['slider', [
    { imagem: '/imagens/foto1.jpg', texto: 'ASSGA - Associação Desportiva' },
    { imagem: '/imagens/foto2.jpg', texto: 'Esporte e integração da ASSGA' },
    { imagem: '/imagens/foto3-1.jpg', texto: 'Futsal e atividades esportivas ASSGA' }
  ]]
]);

function getPersistedPayload() {
  return {
    associados,
    mensalidades,
    carteirinhas,
    eventos,
    noticias,
    momentosAssga,
    contatos,
    voluntarios,
    parceirosApoiadores,
    membrosDiretoria,
    modalidades,
    capitulosEstatuto,
    historiaConteudo,
    assgaConfig,
    comprovantesPix,
    identidadeVisualItens,
    apiData: Object.fromEntries(memoryDataStore),
  };
}

function applyPersistedPayload(parsed: Record<string, unknown>) {
  if (Array.isArray(parsed.associados)) associados.splice(0, associados.length, ...parsed.associados);
  if (Array.isArray(parsed.mensalidades)) mensalidades.splice(0, mensalidades.length, ...parsed.mensalidades);
  if (Array.isArray(parsed.carteirinhas)) carteirinhas.splice(0, carteirinhas.length, ...parsed.carteirinhas);
  if (Array.isArray(parsed.eventos)) eventos.splice(0, eventos.length, ...parsed.eventos);
  if (Array.isArray(parsed.noticias)) noticias.splice(0, noticias.length, ...parsed.noticias);
  if (Array.isArray(parsed.momentosAssga)) momentosAssga.splice(0, momentosAssga.length, ...parsed.momentosAssga);
  if (Array.isArray(parsed.contatos)) contatos.splice(0, contatos.length, ...parsed.contatos);
  if (Array.isArray(parsed.voluntarios)) voluntarios.splice(0, voluntarios.length, ...parsed.voluntarios);
  if (Array.isArray(parsed.parceirosApoiadores)) {
    parceirosApoiadores.splice(0, parceirosApoiadores.length, ...parsed.parceirosApoiadores);
  }
  if (Array.isArray(parsed.membrosDiretoria)) {
    membrosDiretoria.splice(0, membrosDiretoria.length, ...parsed.membrosDiretoria);
  }
  if (Array.isArray(parsed.modalidades)) {
    modalidades.splice(0, modalidades.length, ...parsed.modalidades);
  }
  if (Array.isArray(parsed.capitulosEstatuto)) {
    capitulosEstatuto.splice(0, capitulosEstatuto.length, ...parsed.capitulosEstatuto);
  }
  if (parsed.historiaConteudo && typeof parsed.historiaConteudo === 'object' && !Array.isArray(parsed.historiaConteudo)) {
    Object.assign(historiaConteudo, parsed.historiaConteudo);
  }
  if (parsed.assgaConfig && typeof parsed.assgaConfig === 'object' && !Array.isArray(parsed.assgaConfig)) {
    Object.assign(assgaConfig, parsed.assgaConfig);
  }
  if (Array.isArray(parsed.comprovantesPix)) {
    comprovantesPix.splice(0, comprovantesPix.length, ...parsed.comprovantesPix);
  }
  if (Array.isArray(parsed.identidadeVisualItens)) {
    identidadeVisualItens.splice(0, identidadeVisualItens.length, ...parsed.identidadeVisualItens);
  }
  if (parsed.apiData && typeof parsed.apiData === 'object' && !Array.isArray(parsed.apiData)) {
    for (const [collection, data] of Object.entries(parsed.apiData)) {
      memoryDataStore.set(collection, data);
    }
  }
  memoryDataStore.set('config', assgaConfig);
  memoryDataStore.set('diretoria', membrosDiretoria);
  memoryDataStore.set('estatuto', capitulosEstatuto);
  memoryDataStore.set('historia', historiaConteudo);
}

async function persistDataStore() {
  const write = persistenceQueue.then(async () => {
    const payload = getPersistedPayload();
    if (isCloudPersistenceEnabled()) {
      try {
        cloudRevision = await saveCloudSnapshot(cloudRevision, payload);
      } catch (saveError) {
        try {
          const latestSnapshot = await loadCloudSnapshot();
          if (latestSnapshot) {
            cloudRevision = latestSnapshot.revision;
            applyPersistedPayload(latestSnapshot.data);
          }
        } catch (refreshError) {
          throw new AggregateError(
            [saveError, refreshError],
            'Cloud save failed and the latest ASSGA data could not be reloaded.',
          );
        }
        throw saveError;
      }
      return;
    }

    const dir = path.dirname(dataStorePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dataStorePath, JSON.stringify(payload, null, 2), 'utf8');
  });
  persistenceQueue = write.then(() => undefined, () => undefined);
  await write;
}

async function loadPersistedData() {
  const cloudSnapshot = await loadCloudSnapshot();
  if (cloudSnapshot) {
    cloudRevision = cloudSnapshot.revision;
    applyPersistedPayload(cloudSnapshot.data);
    return;
  }

  if (!fs.existsSync(dataStorePath)) {
    await persistDataStore();
    return;
  }

  const raw = fs.readFileSync(dataStorePath, 'utf8');
  if (!raw.trim()) {
    await persistDataStore();
    return;
  }

  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Local ASSGA data file must contain a JSON object.');
  }
  applyPersistedPayload(parsed as Record<string, unknown>);
}

const dataStoreReady = loadPersistedData();

try {
  fs.mkdirSync(uploadDir, { recursive: true });
} catch (error) {
  console.warn('Upload directory unavailable, falling back to local temp directory.', error);
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const safeOriginalName = file.originalname
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9._-]/g, '');
    cb(null, `${Date.now()}-${safeOriginalName}`);
  },
});

const allowedImageMimeTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/svg+xml',
]);

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (allowedImageMimeTypes.has(file.mimetype)) {
      cb(null, true);
      return;
    }
    cb(new Error('Apenas imagens são permitidas para a foto do associado.'));
  },
});

// Body parsing
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Session handling
app.use(
  cookieSession({
    name: 'assga_session',
    keys: [process.env.SESSION_SECRET || 'assga-potiguar-secret-key-2026'],
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
  })
);

// EJS View Engine
app.set('view engine', 'ejs');
app.set('views', path.join(appDir, 'views'));

// Static files
const publicDir = path.join(appDir, 'public');
app.use(express.static(publicDir));
app.use('/static', express.static(publicDir));
app.use('/static/imagens', express.static(path.join(publicDir, 'imagens')));
app.use('/imagens', express.static(path.join(publicDir, 'imagens')));
app.use('/imagens/uploads', express.static(uploadDir));
app.use('/src/imagens', express.static(path.join(publicDir, 'imagens')));

app.use(async (_req: Request, _res: Response, next) => {
  await dataStoreReady;
  next();
});

// Global template context middleware
app.use((req: Request, res: Response, next) => {
  const userId = req.session?.userId;
  const loggedUser = userId ? associados.find(a => a.id === userId) || null : null;
  res.locals.user = loggedUser;
  res.locals.config = assgaConfig;
  res.locals.parceirosApoiadores = parceirosApoiadores;
  res.locals.totalContatos = contatos.length;
  res.locals.totalVoluntarios = voluntarios.length;
  res.locals.totalDiretoria = membrosDiretoria.length;
  res.locals.totalEsportes = modalidades.length;
  res.locals.totalCapitulosEstatuto = capitulosEstatuto.length;
  res.locals.totalComprovantesPix = comprovantesPix.length;
  res.locals.totalPixPendentes = comprovantesPix.filter(p => p.status === 'Pendente').length;
  res.locals.totalAcessosComSenha = associados.filter(a => Boolean(a.senha_hash)).length;
  res.locals.messages = req.session?.messages || [];
  req.session!.messages = [];
  res.locals.hostUrl = `${req.protocol}://${req.get('host')}`;
  next();
});

// Helper flash messages
function addFlash(req: Request, text: string, type: 'success' | 'danger' | 'warning' | 'info' = 'info') {
  if (!req.session!.messages) req.session!.messages = [];
  req.session!.messages.push({ text, type });
}

function asSingleString(value: string | string[] | Record<string, any> | undefined): string {
  if (Array.isArray(value)) {
    return typeof value[0] === 'string' ? value[0] : String(value[0] ?? '');
  }
  if (typeof value === 'string') {
    return value;
  }
  if (value && typeof value === 'object') {
    return String(value ?? '');
  }
  return '';
}

function requireAdmin(req: Request, res: Response): boolean {
  const isAdminAuthenticated = Boolean(req.session?.adminAuthenticated);
  if (isAdminAuthenticated) {
    return true;
  }

  addFlash(req, 'Acesso restrito: informe a senha do painel administrativo para continuar.', 'warning');
  res.redirect('/admin/login');
  return false;
}

async function resolveFotoUrl(
  fotoArquivo: Express.Multer.File | undefined,
  fotoUrlBody: string | undefined,
): Promise<string> {
  if (fotoArquivo) {
    if (isCloudPersistenceEnabled()) {
      const content = await fs.promises.readFile(fotoArquivo.path);
      const cloudUrl = await saveCloudImage(fotoArquivo.filename, fotoArquivo.mimetype, content);
      if (cloudUrl) return cloudUrl;
    }
    return `/imagens/uploads/${fotoArquivo.filename}`;
  }

  const fallbackUrl = String(fotoUrlBody || '').trim();
  if (fallbackUrl) {
    return fallbackUrl;
  }

  return 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&auto=format&fit=crop&q=80';
}

function hashAssociadoSenha(senha: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(senha, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyAssociadoSenha(senha: string, storedHash: string): boolean {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(senha, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function findAssociadoPorCpf(cpf: string): Associado | undefined {
  const valor = String(cpf || '').trim();
  if (!valor) return undefined;

  const valorLower = valor.toLowerCase();
  const valorDigits = valor.replace(/\D/g, '');

  return associados.find(a =>
    a.cpf.toLowerCase() === valorLower ||
    (valorDigits.length === 11 && a.cpf.replace(/\D/g, '') === valorDigits)
  );
}

function findAssociadoPorIdentificador(identificador: string): Associado | undefined {
  const valor = String(identificador || '').trim();
  if (!valor) return undefined;

  const valorLower = valor.toLowerCase();
  const valorDigits = valor.replace(/\D/g, '');

  return associados.find(a =>
    a.matricula.toLowerCase() === valorLower ||
    a.cpf.toLowerCase() === valorLower ||
    (valorDigits.length >= 7 && a.cpf.replace(/\D/g, '') === valorDigits)
  );
}

// Routes
// 1. Home
app.get('/', (req: Request, res: Response) => {
  const associadosEmDestaque = associados
    .filter(a => a.status === 'Ativo')
    .slice(0, 4);

  res.render('portal/home', {
    title: 'Início - ASSGA Associação dos Surdos',
    activePage: 'home',
    noticias,
    momentosAssga,
    associados: associadosEmDestaque,
  });
});

// 2. História
app.get('/historia', (req: Request, res: Response) => {
  res.render('portal/historia', {
    title: 'Nossa História - ASSGA',
    activePage: 'historia',
    historia: historiaConteudo,
  });
});

// 2.1 Contato
app.get('/contato', (req: Request, res: Response) => {
  res.render('portal/contato', {
    title: 'Fale Conosco - ASSGA',
    activePage: 'contato',
  });
});

// 2.2 Voluntário
app.get('/voluntario', (req: Request, res: Response) => {
  res.render('portal/voluntario', {
    title: 'Seja um Voluntário - ASSGA',
    activePage: 'voluntario',
  });
});

// 3. Estatuto
app.get('/estatuto', (req: Request, res: Response) => {
  const busca = asSingleString(req.query.q).trim().toLowerCase();
  let artigosFiltrados: { numero: number; texto: string; paragrafo_unico?: string }[] = [];

  if (busca) {
    for (const cap of capitulosEstatuto) {
      for (const art of cap.artigos) {
        if (
          art.texto.toLowerCase().includes(busca) ||
          (art.paragrafo_unico && art.paragrafo_unico.toLowerCase().includes(busca)) ||
          art.numero.toString() === busca
        ) {
          artigosFiltrados.push(art);
        }
      }
    }
  }

  res.render('portal/estatuto', {
    title: 'Estatuto Social - ASSGA',
    activePage: 'estatuto',
    capitulos: capitulosEstatuto,
    busca,
    artigosFiltrados,
  });
});

// 4. Diretoria
app.get('/diretoria', (req: Request, res: Response) => {
  const membrosOrdenados = [...membrosDiretoria].sort((a, b) => a.ordem - b.ordem);
  res.render('portal/diretoria', {
    title: 'Diretoria Executiva - ASSGA',
    activePage: 'diretoria',
    membros: membrosOrdenados,
  });
});

// 5. Modalidades Esportivas
app.get('/esportiva', (req: Request, res: Response) => {
  res.render('portal/esportiva', {
    title: 'Departamento Esportivo - ASSGA',
    activePage: 'esportiva',
    modalidades: modalidades.filter(m => m.ativa !== false),
  });
});

// 6. Eventos
app.get('/eventos', (req: Request, res: Response) => {
  res.render('portal/evento', {
    title: 'Agenda de Eventos - ASSGA',
    activePage: 'evento',
    eventos,
  });
});

// 7. Carteirinha
const handleCarteirinha = (req: Request, res: Response) => {
  const reqMatricula = asSingleString(req.params.matricula);
  const loggedUser = res.locals.user as Associado | undefined;

  if (!loggedUser && !reqMatricula) {
    addFlash(req, 'A emissão da carteirinha é restrita a associados cadastrados. Faça login com sua matrícula ou CPF para continuar.', 'warning');
    return res.redirect('/login');
  }

  let targetAssociado: Associado | undefined = loggedUser;

  if (reqMatricula) {
    const byParam = findAssociadoPorIdentificador(reqMatricula);

    if (!byParam) {
      addFlash(req, 'Associado não encontrado para esta carteirinha.', 'danger');
      return res.redirect('/login');
    }

    if (!loggedUser) {
      addFlash(req, 'A emissão da carteirinha é restrita a associados cadastrados. Faça login com sua matrícula ou CPF para continuar.', 'warning');
      return res.redirect('/login');
    }

    if (loggedUser.id !== byParam.id) {
      return res.redirect('/area-associado');
    }

    targetAssociado = byParam;
  }

  if (!targetAssociado) {
    addFlash(req, 'Associado não encontrado para esta carteirinha.', 'danger');
    return res.redirect('/login');
  }

  const carteirinha = carteirinhas.find(c => c.associado_id === targetAssociado!.id) || {
    id: 999,
    associado_id: targetAssociado.id,
    codigo_autenticacao: `ASSGA-${targetAssociado.matricula}-VAL-2026`,
    data_emissao: '2024-01-01',
    data_validade: targetAssociado.validade_carteirinha,
    via: 1,
    ativa: targetAssociado.status === 'Ativo',
  };

  res.render('portal/carteirinha', {
    title: 'Carteirinha Oficial do Associado - ASSGA',
    activePage: 'carteirinha',
    associado: targetAssociado,
    carteirinha,
  });
};

app.get('/carteirinha', handleCarteirinha);
app.get('/carteirinha/:matricula', handleCarteirinha);

// 8. Pagamento / PIX
app.get('/pagamento', (req: Request, res: Response) => {
  res.render('portal/pagamento', {
    title: 'Mensalidades e Contribuição PIX - ASSGA',
    activePage: 'pagamento',
  });
});

app.post('/pagamento', async (req: Request, res: Response) => {
  const { identificador, mes_referencia, observacoes } = req.body;
  const identificadorLimpo = String(identificador || '').trim();
  const cleanId = identificadorLimpo.toLowerCase();
  const cleanDigits = cleanId.replace(/\D/g, '');
  const mesRef = Number(mes_referencia) || 9;
  const valorPadrao = Number(assgaConfig.valor_mensalidade) || 25.00;
  const obsTexto = observacoes ? String(observacoes).trim() : undefined;

  // Find associado if matches matricula, cpf, or name
  const foundAssoc = cleanId
    ? associados.find(
        a =>
          a.matricula.toLowerCase() === cleanId ||
          (cleanDigits.length >= 7 && a.cpf.replace(/\D/g, '') === cleanDigits) ||
          a.nome.toLowerCase().includes(cleanId)
      )
    : undefined;

  const baseId = Date.now();
  comprovantesPix.unshift({
    id: baseId,
    identificador: identificadorLimpo || 'Não informado',
    associado_id: foundAssoc?.id,
    associado_nome: foundAssoc?.nome,
    mes_referencia: mesRef,
    ano_referencia: 2026,
    valor: valorPadrao,
    observacoes: obsTexto,
    status: foundAssoc ? 'Confirmado' : 'Pendente',
    criado_em: new Date().toISOString(),
  });

  if (foundAssoc) {
    mensalidades.unshift({
      id: baseId + 1,
      associado_id: foundAssoc.id,
      mes_referencia: mesRef,
      ano_referencia: 2026,
      valor: valorPadrao,
      data_pagamento: new Date().toISOString().split('T')[0],
      status: 'Pago',
      metodo: 'PIX',
      observacoes: obsTexto,
    });
    await persistDataStore();
    addFlash(req, `Comprovante registrado com sucesso para ${foundAssoc.nome}! Mensalidade confirmada.`, 'success');
    if (res.locals.user) {
      return res.redirect('/area-associado');
    }
  } else {
    await persistDataStore();
    addFlash(req, 'Comprovante recebido pela tesouraria da ASSGA para conferência manual.', 'success');
  }

  res.redirect('/pagamento');
});

// 9. Login
app.get('/login', (req: Request, res: Response) => {
  if (res.locals.user) {
    return res.redirect('/area-associado');
  }
  res.render('portal/login', {
    title: 'Área do Associado - Login - ASSGA',
    activePage: 'login',
    error: null,
  });
});

app.post('/login', (req: Request, res: Response) => {
  const cpfRaw = asSingleString(req.body.cpf).trim();
  const senhaRaw = asSingleString(req.body.senha);

  if (!cpfRaw || !senhaRaw) {
    return res.render('portal/login', {
      title: 'Área do Associado - Login - ASSGA',
      activePage: 'login',
      error: 'Informe seu CPF e sua senha para acessar o painel.',
    });
  }

  const user = findAssociadoPorCpf(cpfRaw);

  if (!user) {
    return res.render('portal/login', {
      title: 'Área do Associado - Login - ASSGA',
      activePage: 'login',
      error: 'CPF ou senha inválidos. Verifique e tente novamente.',
    });
  }

  if (!user.senha_hash) {
    return res.render('portal/login', {
      title: 'Área do Associado - Login - ASSGA',
      activePage: 'login',
      error: 'Sua senha ainda não foi definida. Fale com a secretaria da ASSGA.',
    });
  }

  if (!verifyAssociadoSenha(senhaRaw, user.senha_hash)) {
    return res.render('portal/login', {
      title: 'Área do Associado - Login - ASSGA',
      activePage: 'login',
      error: 'CPF ou senha inválidos. Verifique e tente novamente.',
    });
  }

  req.session!.userId = user.id;
  addFlash(req, `Bem-vindo(a), ${user.nome}!`, 'success');
  return res.redirect('/area-associado');
});

// 10. Logout
app.get('/logout', (req: Request, res: Response) => {
  req.session = null;
  res.redirect('/');
});

// 11. Área do Associado
app.get('/area-associado', (req: Request, res: Response) => {
  if (!res.locals.user) {
    addFlash(req, 'Por favor, informe seu CPF e senha para acessar o painel.', 'warning');
    return res.redirect('/login');
  }

  const userMensalidades = mensalidades.filter(m => m.associado_id === res.locals.user.id);

  res.render('portal/area_associado', {
    title: `Meu Painel - ${res.locals.user.nome} - ASSGA`,
    activePage: 'area_associado',
    associado: res.locals.user,
    mensalidades: userMensalidades,
  });
});

// 12. Validação eletrônica de carteirinha via QR Code
app.get('/validar/:codigo', (req: Request, res: Response) => {
  const codigo = asSingleString(req.params.codigo);
  const cart = carteirinhas.find(c => c.codigo_autenticacao.toLowerCase() === codigo.toLowerCase());

  let targetAssociado: Associado | null = null;
  let valida = false;

  if (cart) {
    targetAssociado = associados.find(a => a.id === cart.associado_id) || null;
    valida = cart.ativa && targetAssociado?.status === 'Ativo';
  }

  if (!cart || !targetAssociado) {
    return res.render('portal/validar', {
      title: 'Validação de Carteirinha - ASSGA',
      activePage: 'validar',
      valida: false,
      associado: {
        nome: 'Registro Não Encontrado',
        matricula: 'N/A',
        categoria: 'N/A',
        status: 'Inexistente',
      },
      carteirinha: {
        codigo_autenticacao: codigo,
        data_validade: '2026-12-31',
      },
    });
  }

  res.render('portal/validar', {
    title: 'Validação Eletrônica de Carteirinha - ASSGA',
    activePage: 'validar',
    valida,
    associado: targetAssociado,
    carteirinha: cart,
  });
});

// ==========================================
// PAINEL ADMINISTRATIVO (ADMIN ROUTES)
// ==========================================

app.get('/admin/login', (req: Request, res: Response) => {
  if (req.session?.adminAuthenticated) {
    return res.redirect('/admin');
  }

  res.render('admin/login', {
    title: 'Login do Administrador - ASSGA',
    activePage: 'admin',
    bodyClass: 'admin-theme',
    error: null,
  });
});

app.post('/admin/login', (req: Request, res: Response) => {
  const senha = asSingleString(req.body.senha);

  if (isValidAdminPassword(senha)) {
    req.session!.adminAuthenticated = true;
    addFlash(req, 'Login do painel administrativo realizado com sucesso.', 'success');
    return res.redirect('/admin');
  }

  res.render('admin/login', {
    title: 'Login do Administrador - ASSGA',
    activePage: 'admin',
    bodyClass: 'admin-theme',
    error: 'Senha inválida. Tente novamente.',
  });
});

app.get('/admin/logout', (req: Request, res: Response) => {
  req.session = null;
  res.redirect('/admin/login');
});

// Helper para mapa de associados
const getAssociadosMap = () => Object.fromEntries(associados.map(a => [a.id, a]));

// 1. Dashboard Admin
app.get('/admin', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const sociosAtivos = associados.filter(a => a.status === 'Ativo').length;
  const sociosPendentes = associados.filter(a => a.status === 'Pendente').length;
  const carteirinhasAtivas = carteirinhas.filter(c => c.ativa).length;
  const mensalidadesPagas = mensalidades.filter(m => m.status === 'Pago').length;
  const mensalidadesPendentes = mensalidades.filter(m => m.status !== 'Pago').length;
  const totalArrecadado = mensalidades
    .filter(m => m.status === 'Pago')
    .reduce((acc, m) => acc + m.valor, 0);

  res.render('admin/dashboard', {
    title: 'Painel Geral - Administração ASSGA',
    activePage: 'admin',
    bodyClass: 'admin-theme',
    activeAdminTab: 'dashboard',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    totalContatos: contatos.length,
    totalVoluntarios: voluntarios.length,
    stats: {
      totalSocios: associados.length,
      sociosAtivos,
      sociosPendentes,
      carteirinhasAtivas,
      mensalidadesPagas,
      mensalidadesPendentes,
      totalArrecadado,
      totalEventos: eventos.length,
      totalContatos: contatos.length,
      totalVoluntarios: voluntarios.length,
      totalDiretoria: membrosDiretoria.length,
      totalEsportes: modalidades.length,
      totalCapitulosEstatuto: capitulosEstatuto.length,
      totalComprovantesPix: comprovantesPix.length,
      totalPixPendentes: comprovantesPix.filter(p => p.status === 'Pendente').length,
    },
    ultimosAssociados: associados.slice(0, 6),
    ultimasMensalidades: mensalidades.slice(0, 6),
    ultimosContatos: contatos.slice(0, 5),
    ultimosVoluntarios: voluntarios.slice(0, 5),
    associadosMap: getAssociadosMap(),
  });
});

// 2. Lista de Associados
app.get('/admin/associados', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const busca = asSingleString(req.query.busca).trim().toLowerCase();
  const statusFiltro = asSingleString(req.query.status).trim();
  const categoriaFiltro = asSingleString(req.query.categoria).trim();

  let lista = [...associados];

  if (busca) {
    lista = lista.filter(
      a =>
        a.nome.toLowerCase().includes(busca) ||
        a.matricula.toLowerCase().includes(busca) ||
        a.cpf.replace(/\D/g, '').includes(busca.replace(/\D/g, '')) ||
        a.cidade.toLowerCase().includes(busca)
    );
  }

  if (statusFiltro) {
    lista = lista.filter(a => a.status === statusFiltro);
  }

  if (categoriaFiltro) {
    lista = lista.filter(a => a.categoria === categoriaFiltro);
  }

  res.render('admin/associados', {
    title: 'Lista de Associados - Gestão ASSGA',
    activePage: 'admin_associados',
    bodyClass: 'admin-theme',
    activeAdminTab: 'associados',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    associados: lista,
    busca,
    statusFiltro,
    categoriaFiltro,
  });
});

// Novo Cadastro de Associado
app.get('/admin/associados/novo', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  res.render('admin/associado_novo', {
    title: 'Novo Cadastro - Gestão ASSGA',
    activePage: 'admin_associados',
    bodyClass: 'admin-theme',
    activeAdminTab: 'associados',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
  });
});

// Novo Associado
app.post('/admin/associados/novo', upload.single('foto'), async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const {
    nome,
    categoria,
    cpf,
    rg,
    data_nascimento,
    email,
    telefone,
    identidade_surda,
    tipo_sanguineo,
    validade_carteirinha,
    cidade,
    foto_url,
    senha,
  } = req.body;

  const fotoUrlFinal = await resolveFotoUrl(req.file, foto_url);
  const senhaLimpa = asSingleString(senha);

  const novoId = Date.now();
  const matriculaSeq = String(associados.length + 1).padStart(3, '0');
  const novaMatricula = `ASG-2026-${matriculaSeq}`;

  const tiposSanguineosValidos = new Set(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']);
  const tipoSanguineoLimpo = String(tipo_sanguineo || '').trim().toUpperCase();
  const tipoSanguineoFinal = tiposSanguineosValidos.has(tipoSanguineoLimpo) ? tipoSanguineoLimpo : '';

  const novoAssociado: Associado = {
    id: novoId,
    matricula: novaMatricula,
    nome: String(nome || 'Novo Associado').trim(),
    categoria: String(categoria || 'Sócio Atleta'),
    cpf: String(cpf || '').trim(),
    rg: String(rg || '').trim(),
    data_nascimento: String(data_nascimento || '2000-01-01'),
    email: String(email || '').trim(),
    telefone: String(telefone || '').trim(),
    identidade_surda: String(identidade_surda || 'Surdo(a)'),
    tipo_sanguineo: tipoSanguineoFinal,
    data_filiacao: new Date().toISOString().split('T')[0],
    status: 'Ativo',
    validade_carteirinha: String(validade_carteirinha || '2026-12-31'),
    cidade: String(cidade || 'São Gonçalo do Amarante'),
    estado: 'RN',
    foto_url: fotoUrlFinal,
    senha_hash: senhaLimpa ? hashAssociadoSenha(senhaLimpa) : undefined,
  };

  associados.unshift(novoAssociado);

  // Gera carteirinha oficial vinculada
  const randomHex = Math.random().toString(36).substring(2, 8).toUpperCase();
  const codigoAutenticacao = `ASSGA-2026-${matriculaSeq}-AUTH-${randomHex}`;

  carteirinhas.unshift({
    id: novoId,
    associado_id: novoId,
    codigo_autenticacao: codigoAutenticacao,
    data_emissao: new Date().toISOString().split('T')[0],
    data_validade: novoAssociado.validade_carteirinha,
    via: 1,
    ativa: true,
  });
  await persistDataStore();

  addFlash(req, `Associado ${novoAssociado.nome} (${novaMatricula}) cadastrado com sucesso! Carteirinha digital gerada.`, 'success');
  res.redirect('/admin/associados');
});

// Editar Associado
app.post('/admin/associados/:id/editar', upload.single('foto'), async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const assoc = associados.find(a => a.id === id);

  if (assoc) {
    assoc.nome = req.body.nome || assoc.nome;
    assoc.cpf = req.body.cpf || assoc.cpf;
    assoc.rg = req.body.rg || assoc.rg;
    assoc.data_nascimento = req.body.data_nascimento || assoc.data_nascimento;
    assoc.email = req.body.email || assoc.email;
    assoc.telefone = req.body.telefone || assoc.telefone;
    assoc.categoria = req.body.categoria || assoc.categoria;
    assoc.identidade_surda = req.body.identidade_surda || assoc.identidade_surda;
    if (req.body.tipo_sanguineo !== undefined) {
      const tiposSanguineosValidos = new Set(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']);
      const tipoLimpo = asSingleString(req.body.tipo_sanguineo).trim().toUpperCase();
      assoc.tipo_sanguineo = tiposSanguineosValidos.has(tipoLimpo) ? tipoLimpo : '';
    }
    assoc.validade_carteirinha = req.body.validade_carteirinha || assoc.validade_carteirinha;
    assoc.cidade = req.body.cidade || assoc.cidade;
    assoc.status = req.body.status || assoc.status;
    assoc.foto_url = await resolveFotoUrl(req.file, req.body.foto_url || assoc.foto_url);
    const novaSenha = asSingleString(req.body.senha);
    if (novaSenha) {
      assoc.senha_hash = hashAssociadoSenha(novaSenha);
    }

    // Atualiza validade da carteirinha também
    const cart = carteirinhas.find(c => c.associado_id === id);
    if (cart) {
      cart.data_validade = assoc.validade_carteirinha;
      cart.ativa = assoc.status === 'Ativo';
    }

    await persistDataStore();
    addFlash(req, `Dados de ${assoc.nome} atualizados com sucesso!`, 'success');
  } else {
    addFlash(req, 'Associado não encontrado.', 'danger');
  }

  res.redirect('/admin/associados');
});

// Alterar Status do Associado
app.post('/admin/associados/:id/status', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const assoc = associados.find(a => a.id === id);

  if (assoc) {
    assoc.status = req.body.status as 'Ativo' | 'Pendente' | 'Inativo';
    const cart = carteirinhas.find(c => c.associado_id === id);
    if (cart) cart.ativa = assoc.status === 'Ativo';

    const statusType = assoc.status === 'Ativo' ? 'success' : assoc.status === 'Pendente' ? 'warning' : 'danger';
    await persistDataStore();
    addFlash(req, `Status de ${assoc.nome} alterado para ${assoc.status}!`, statusType);
  }

  res.redirect('/admin/associados');
});

// Excluir Associado
app.post('/admin/associados/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = associados.findIndex(a => a.id === id);

  if (index !== -1) {
    const nome = associados[index].nome;
    associados.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Associado ${nome} removido do quadro.`, 'warning');
  }

  res.redirect('/admin/associados');
});

// 3. Lista de Mensalidades
app.get('/admin/mensalidades', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const statusFiltro = asSingleString(req.query.status).trim();
  const mesFiltro = Number(asSingleString(req.query.mes)) || 0;
  const anoFiltro = Number(asSingleString(req.query.ano)) || 0;

  let lista = [...mensalidades];

  if (statusFiltro) {
    lista = lista.filter(m => m.status === statusFiltro);
  }
  if (mesFiltro) {
    lista = lista.filter(m => m.mes_referencia === mesFiltro);
  }
  if (anoFiltro) {
    lista = lista.filter(m => m.ano_referencia === anoFiltro);
  }

  res.render('admin/mensalidades', {
    title: 'Controle de Mensalidades - Gestão ASSGA',
    activePage: 'admin_mensalidades',
    bodyClass: 'admin-theme',
    activeAdminTab: 'mensalidades',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    mensalidades: lista,
    associados,
    associadosMap: getAssociadosMap(),
    statusFiltro,
    mesFiltro,
    anoFiltro,
  });
});

// Novo Lançamento de Mensalidade
app.post('/admin/mensalidades/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const { associado_id, mes_referencia, ano_referencia, valor, metodo, status, observacoes } = req.body;
  const assocId = Number(associado_id);

  mensalidades.unshift({
    id: Date.now(),
    associado_id: assocId,
    mes_referencia: Number(mes_referencia) || 9,
    ano_referencia: Number(ano_referencia) || 2026,
    valor: Number(valor) || 25.00,
    metodo: String(metodo || 'PIX'),
    status: (status as 'Pago' | 'Pendente') || 'Pago',
    data_pagamento: status === 'Pago' ? new Date().toISOString().split('T')[0] : undefined,
    observacoes: observacoes ? String(observacoes) : undefined,
  });
  await persistDataStore();

  addFlash(req, 'Lançamento de mensalidade registrado com sucesso!', 'success');
  res.redirect('/admin/mensalidades');
});

// Alterar Status da Mensalidade
app.post('/admin/mensalidades/:id/status', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const m = mensalidades.find(item => item.id === id);

  if (m) {
    m.status = req.body.novoStatus as 'Pago' | 'Pendente' | 'Atrasado';
    if (m.status === 'Pago') {
      m.data_pagamento = new Date().toISOString().split('T')[0];
    } else {
      m.data_pagamento = undefined;
    }
    const statusType = m.status === 'Pago' ? 'success' : m.status === 'Pendente' ? 'warning' : 'danger';
    await persistDataStore();
    addFlash(req, `Status da mensalidade atualizado para ${m.status}!`, statusType);
  }

  res.redirect('/admin/mensalidades');
});

// Excluir Mensalidade
app.post('/admin/mensalidades/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = mensalidades.findIndex(item => item.id === id);

  if (index !== -1) {
    const valor = mensalidades[index].valor;
    mensalidades.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Mensalidade de R$ ${Number(valor).toFixed(2).replace('.', ',')} removida com sucesso.`, 'warning');
  }

  res.redirect('/admin/mensalidades');
});

app.delete('/admin/mensalidades/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = mensalidades.findIndex(item => item.id === id);

  if (index !== -1) {
    const valor = mensalidades[index].valor;
    mensalidades.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Mensalidade de R$ ${Number(valor).toFixed(2).replace('.', ',')} removida com sucesso.`, 'warning');
  }

  res.redirect('/admin/mensalidades');
});

// 4. Lista de Carteirinhas
app.get('/admin/carteirinhas', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  res.render('admin/carteirinhas', {
    title: 'Carteirinhas Digitais & QR - Gestão ASSGA',
    activePage: 'admin_carteirinhas',
    bodyClass: 'admin-theme',
    activeAdminTab: 'carteirinhas',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    carteirinhas,
    associados,
    associadosMap: getAssociadosMap(),
  });
});

// Cadastrar / Emitir Nova Carteirinha no Admin
app.post('/admin/carteirinhas/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const assocId = Number(req.body.associado_id);
  const assoc = associados.find(a => a.id === assocId);
  if (!assoc) {
    addFlash(req, 'Selecione um associado válido para emitir a carteirinha.', 'danger');
    return res.redirect('/admin/carteirinhas');
  }

  const dataValidade = asSingleString(req.body.data_validade).trim() || assoc.validade_carteirinha || '2026-12-31';
  const viaInput = Number(req.body.via);
  const existingCount = carteirinhas.filter(c => c.associado_id === assoc.id).length;
  const via = viaInput > 0 ? viaInput : existingCount + 1;
  const ativa = req.body.ativa === 'on' || req.body.ativa === 'true' || req.body.ativa === undefined;
  const randomHex = Math.random().toString(36).substring(2, 8).toUpperCase();
  const seq = String(carteirinhas.length + 1).padStart(3, '0');
  const codigoAutenticacao = `ASSGA-2026-${seq}-AUTH-${randomHex}`;

  carteirinhas.unshift({
    id: Date.now(),
    associado_id: assoc.id,
    codigo_autenticacao: codigoAutenticacao,
    data_emissao: new Date().toISOString().split('T')[0],
    data_validade: dataValidade,
    via,
    ativa,
  });

  assoc.validade_carteirinha = dataValidade;
  await persistDataStore();
  addFlash(req, `Carteirinha ${codigoAutenticacao} (${via}ª via) cadastrada para ${assoc.nome}!`, 'success');
  res.redirect('/admin/carteirinhas');
});

// Alternar Status da Carteirinha (Ativa / Inativa)
app.post('/admin/carteirinhas/:id/toggle', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const cart = carteirinhas.find(c => c.id === id);

  if (cart) {
    cart.ativa = !cart.ativa;
    await persistDataStore();
    addFlash(req, `Carteirinha ${cart.codigo_autenticacao} ${cart.ativa ? 'ativada' : 'suspensa'} com sucesso!`, 'info');
  }

  res.redirect('/admin/carteirinhas');
});

// Excluir Carteirinha
app.post('/admin/carteirinhas/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = carteirinhas.findIndex(c => c.id === id);

  if (index !== -1) {
    const codigo = carteirinhas[index].codigo_autenticacao;
    carteirinhas.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Carteirinha ${codigo} removida com sucesso.`, 'warning');
  }

  res.redirect('/admin/carteirinhas');
});

// Renovar Carteirinha (+1 Ano)
app.post('/admin/carteirinhas/:id/renovar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const cart = carteirinhas.find(c => c.id === id);

  if (cart) {
    const anoAtual = parseInt(cart.data_validade.split('-')[0], 10) || 2026;
    const novoAno = anoAtual + 1;
    cart.data_validade = `${novoAno}-12-31`;
    cart.ativa = true;

    const assoc = associados.find(a => a.id === cart.associado_id);
    if (assoc) {
      assoc.validade_carteirinha = cart.data_validade;
      assoc.status = 'Ativo';
    }

    await persistDataStore();
    addFlash(req, `Validade da carteirinha renovada com sucesso até 31/12/${novoAno}!`, 'success');
  }

  res.redirect('/admin/carteirinhas');
});

// 5. Comunicação por SMS
app.get('/admin/comunicacao', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const destinatariosAtivos = associados.filter(a => a.status === 'Ativo').length;

  res.render('admin/comunicacao', {
    title: 'Comunicação por SMS - Gestão ASSGA',
    activePage: 'admin_comunicacao',
    bodyClass: 'admin-theme',
    activeAdminTab: 'comunicacao',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    destinatariosAtivos,
    ultimaMensagem: asSingleString(req.query.ultimaMensagem),
  });
});

app.post('/admin/comunicacao/enviar', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const mensagem = String(req.body.mensagem || '').trim();

  if (!mensagem) {
    addFlash(req, 'Escreva uma mensagem para enviar por SMS.', 'warning');
    return res.redirect('/admin/comunicacao');
  }

  const destinatarios = associados.filter(a => a.status === 'Ativo' && a.telefone).map(a => a.telefone);
  const totalDestinatarios = destinatarios.length;

  if (!totalDestinatarios) {
    addFlash(req, 'Nenhum associado ativo com telefone cadastrado para receber SMS.', 'warning');
    return res.redirect('/admin/comunicacao');
  }

  const resumo = `SMS enviado para ${totalDestinatarios} associado(s) ativo(s).`;
  addFlash(req, `${resumo} Mensagem registrada no sistema para envio em massa.`, 'success');
  return res.redirect(`/admin/comunicacao?ultimaMensagem=${encodeURIComponent(mensagem.slice(0, 140))}`);
});

// 6. Conteúdo do Portal
app.get('/admin/conteudo', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  res.render('admin/conteudo', {
    title: 'Conteúdo do Portal - Gestão ASSGA',
    activePage: 'admin_conteudo',
    bodyClass: 'admin-theme',
    activeAdminTab: 'conteudo',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    momentosAssga,
    noticias,
    parceirosApoiadores,
  });
});

app.post('/admin/conteudo/parceiro/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const nome = String(req.body.nome || '').trim();
  const link = String(req.body.link || '').trim();
  const imagem = String(req.body.imagem || '').trim();

  if (!nome || !imagem) {
    addFlash(req, 'Informe o nome e a imagem do parceiro ou apoiador.', 'warning');
    return res.redirect('/admin/conteudo');
  }

  parceirosApoiadores.unshift({
    id: Date.now(),
    nome,
    link: link || '#',
    imagem,
    ordem: parceirosApoiadores.length + 1,
  });
  await persistDataStore();

  addFlash(req, 'Parceiro/apoiador cadastrado com sucesso!', 'success');
  res.redirect('/admin/conteudo');
});

app.post('/admin/conteudo/parceiro/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = parceirosApoiadores.findIndex(item => item.id === id);

  if (index !== -1) {
    const nome = parceirosApoiadores[index].nome;
    parceirosApoiadores.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Parceiro/apoiador "${nome}" removido.`, 'warning');
  }

  res.redirect('/admin/conteudo');
});

app.post('/admin/conteudo/momento/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const { titulo, subtitulo, badge, imagem } = req.body;

  momentosAssga.unshift({
    id: Date.now(),
    titulo: String(titulo || 'Novo momento da ASSGA').trim(),
    subtitulo: String(subtitulo || 'Descrição do destaque no portal público.').trim(),
    imagem: String(imagem || '/imagens/Assga_foto.jpg').trim(),
    badge: String(badge || 'Comunidade & Liderança').trim(),
    ordem: momentosAssga.length + 1,
  });
  await persistDataStore();

  addFlash(req, 'Novo momento da ASSGA adicionado ao portal!', 'success');
  res.redirect('/admin/conteudo');
});

app.post('/admin/conteudo/momento/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = momentosAssga.findIndex(item => item.id === id);

  if (index !== -1) {
    const titulo = momentosAssga[index].titulo;
    momentosAssga.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Momento "${titulo}" removido do portal.`, 'warning');
  }

  res.redirect('/admin/conteudo');
});

app.post('/admin/conteudo/noticia/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const { titulo, conteudo, imagem, data } = req.body;

  noticias.unshift({
    id: Date.now(),
    titulo: String(titulo || 'Nova notícia ASSGA').trim(),
    conteudo: String(conteudo || 'Texto da notícia em destaque.').trim(),
    imagem: String(imagem || '/imagens/foto1.jpg').trim(),
    data: String(data || new Date().toLocaleDateString('pt-BR')),
    destaque: true,
  });
  await persistDataStore();

  addFlash(req, 'Notícia em destaque publicada com sucesso!', 'success');
  res.redirect('/admin/conteudo');
});

app.post('/admin/conteudo/noticia/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = noticias.findIndex(item => item.id === id);

  if (index !== -1) {
    const titulo = noticias[index].titulo;
    noticias.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Notícia "${titulo}" removida do destaque.`, 'warning');
  }

  res.redirect('/admin/conteudo');
});

// 7. Lista de Eventos
app.get('/admin/eventos', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  res.render('admin/eventos', {
    title: 'Gestão de Eventos - Gestão ASSGA',
    activePage: 'admin_eventos',
    bodyClass: 'admin-theme',
    activeAdminTab: 'eventos',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    eventos,
  });
});

// Novo Evento
app.post('/admin/eventos/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const { titulo, tipo, data_inicio, local, descricao, imagem_url, libras_disponivel } = req.body;

  eventos.unshift({
    id: Date.now(),
    titulo: String(titulo || 'Novo Evento ASSGA').trim(),
    tipo: String(tipo || 'Esportivo'),
    data_inicio: String(data_inicio || new Date().toISOString()),
    local: String(local || 'Sede da ASSGA').trim(),
    descricao: String(descricao || '').trim(),
    imagem_url: String(imagem_url || '/imagens/foto1.jpg'),
    libras_disponivel: libras_disponivel === 'on' || libras_disponivel === 'true',
    destaque: true,
    ativo: true,
  });
  await persistDataStore();

  addFlash(req, 'Novo evento cadastrado com sucesso no portal!', 'success');
  res.redirect('/admin/eventos');
});

// Editar Evento
app.post('/admin/eventos/:id/editar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const ev = eventos.find(e => e.id === id);

  if (ev) {
    ev.titulo = String(req.body.titulo || ev.titulo).trim();
    ev.tipo = String(req.body.tipo || ev.tipo).trim();
    ev.data_inicio = String(req.body.data_inicio || ev.data_inicio).trim();
    ev.local = String(req.body.local || ev.local).trim();
    ev.descricao = String(req.body.descricao ?? ev.descricao).trim();
    ev.imagem_url = String(req.body.imagem_url || ev.imagem_url).trim();
    ev.libras_disponivel = req.body.libras_disponivel === 'on' || req.body.libras_disponivel === 'true';
    ev.ativo = req.body.ativo === 'on' || req.body.ativo === 'true';
    await persistDataStore();
    addFlash(req, `Evento "${ev.titulo}" atualizado com sucesso!`, 'success');
  }

  res.redirect('/admin/eventos');
});

// Excluir Evento
app.post('/admin/eventos/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = eventos.findIndex(e => e.id === id);

  if (index !== -1) {
    const tit = eventos[index].titulo;
    eventos.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Evento "${tit}" excluído com sucesso.`, 'warning');
  }

  res.redirect('/admin/eventos');
});

// 8. Mensagens de Contato
app.get('/admin/contatos', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const busca = asSingleString(req.query.busca).trim().toLowerCase();
  let lista = [...contatos];

  if (busca) {
    lista = lista.filter(
      c =>
        c.nome.toLowerCase().includes(busca) ||
        c.email.toLowerCase().includes(busca) ||
        c.telefone.toLowerCase().includes(busca) ||
        c.mensagem.toLowerCase().includes(busca)
    );
  }

  res.render('admin/contatos', {
    title: 'Mensagens de Contato - Gestão ASSGA',
    activePage: 'admin_contatos',
    bodyClass: 'admin-theme',
    activeAdminTab: 'contatos',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    totalContatos: contatos.length,
    totalVoluntarios: voluntarios.length,
    contatos: lista,
    busca,
  });
});

app.post('/admin/contatos/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = contatos.findIndex(c => c.id === id);

  if (index !== -1) {
    const nome = contatos[index].nome;
    contatos.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Mensagem de ${nome} removida com sucesso.`, 'warning');
  }

  res.redirect('/admin/contatos');
});

app.post('/admin/contatos/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const nome = asSingleString(req.body.nome).trim();
  const email = asSingleString(req.body.email).trim();
  const telefone = asSingleString(req.body.telefone).trim();
  const mensagem = asSingleString(req.body.mensagem).trim();

  if (!nome || !mensagem) {
    addFlash(req, 'Informe pelo menos nome e mensagem para cadastrar o contato.', 'warning');
    return res.redirect('/admin/contatos');
  }

  contatos.unshift({
    id: Date.now(),
    nome,
    email: email || 'Não informado',
    telefone: telefone || 'Não informado',
    mensagem,
    criado_em: new Date().toISOString(),
  });

  await persistDataStore();
  addFlash(req, `Contato de ${nome} cadastrado com sucesso!`, 'success');
  res.redirect('/admin/contatos');
});

app.post('/admin/contatos/:id/editar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const item = contatos.find(c => c.id === id);

  if (item) {
    item.nome = asSingleString(req.body.nome).trim() || item.nome;
    item.email = asSingleString(req.body.email).trim() || item.email;
    item.telefone = asSingleString(req.body.telefone).trim() || item.telefone;
    item.mensagem = asSingleString(req.body.mensagem).trim() || item.mensagem;
    await persistDataStore();
    addFlash(req, `Contato de ${item.nome} atualizado com sucesso!`, 'success');
  }

  res.redirect('/admin/contatos');
});

// 9. Cadastros de Voluntários
app.get('/admin/voluntarios', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const busca = asSingleString(req.query.busca).trim().toLowerCase();
  let lista = [...voluntarios];

  if (busca) {
    lista = lista.filter(
      v =>
        v.nome.toLowerCase().includes(busca) ||
        v.email.toLowerCase().includes(busca) ||
        v.telefone.toLowerCase().includes(busca) ||
        v.mensagem.toLowerCase().includes(busca)
    );
  }

  res.render('admin/voluntarios', {
    title: 'Cadastros de Voluntários - Gestão ASSGA',
    activePage: 'admin_voluntarios',
    bodyClass: 'admin-theme',
    activeAdminTab: 'voluntarios',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    totalContatos: contatos.length,
    totalVoluntarios: voluntarios.length,
    voluntarios: lista,
    busca,
  });
});

app.post('/admin/voluntarios/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = voluntarios.findIndex(v => v.id === id);

  if (index !== -1) {
    const nome = voluntarios[index].nome;
    voluntarios.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Cadastro de voluntário de ${nome} removido com sucesso.`, 'warning');
  }

  res.redirect('/admin/voluntarios');
});

app.post('/admin/voluntarios/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const nome = asSingleString(req.body.nome).trim();
  const email = asSingleString(req.body.email).trim();
  const telefone = asSingleString(req.body.telefone).trim();
  const idade = asSingleString(req.body.idade).trim();
  const mensagem = asSingleString(req.body.mensagem).trim();

  if (!nome || !telefone) {
    addFlash(req, 'Informe pelo menos nome e telefone para cadastrar o voluntário.', 'warning');
    return res.redirect('/admin/voluntarios');
  }

  voluntarios.unshift({
    id: Date.now(),
    nome,
    email: email || 'Não informado',
    telefone,
    idade: idade || 'Não informada',
    mensagem: mensagem || 'Disponível para ajudar a ASSGA.',
    criado_em: new Date().toISOString(),
  });

  await persistDataStore();
  addFlash(req, `Voluntário ${nome} cadastrado com sucesso!`, 'success');
  res.redirect('/admin/voluntarios');
});

app.post('/admin/voluntarios/:id/editar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const item = voluntarios.find(v => v.id === id);

  if (item) {
    item.nome = asSingleString(req.body.nome).trim() || item.nome;
    item.email = asSingleString(req.body.email).trim() || item.email;
    item.telefone = asSingleString(req.body.telefone).trim() || item.telefone;
    item.idade = asSingleString(req.body.idade).trim() || item.idade;
    item.mensagem = asSingleString(req.body.mensagem).trim() || item.mensagem;
    await persistDataStore();
    addFlash(req, `Cadastro de voluntário de ${item.nome} atualizado com sucesso!`, 'success');
  }

  res.redirect('/admin/voluntarios');
});

// 10. Gestão da História
app.get('/admin/historia', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  res.render('admin/historia', {
    title: 'História da ASSGA - Gestão ASSGA',
    activePage: 'admin_historia',
    bodyClass: 'admin-theme',
    activeAdminTab: 'historia',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    historia: historiaConteudo,
  });
});

app.post('/admin/historia/salvar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const {
    badge,
    titulo,
    subtitulo,
    origem_titulo,
    paragrafo_1,
    paragrafo_2,
    citacao,
    missao_titulo,
    missao_texto,
    valores,
  } = req.body;

  historiaConteudo.badge = String(badge || historiaConteudo.badge).trim();
  historiaConteudo.titulo = String(titulo || historiaConteudo.titulo).trim();
  historiaConteudo.subtitulo = String(subtitulo || historiaConteudo.subtitulo).trim();
  historiaConteudo.origem_titulo = String(origem_titulo || historiaConteudo.origem_titulo).trim();
  historiaConteudo.paragrafo_1 = String(paragrafo_1 || historiaConteudo.paragrafo_1).trim();
  historiaConteudo.paragrafo_2 = String(paragrafo_2 || '').trim();
  historiaConteudo.citacao = String(citacao || '').trim();
  historiaConteudo.missao_titulo = String(missao_titulo || historiaConteudo.missao_titulo).trim();
  historiaConteudo.missao_texto = String(missao_texto || historiaConteudo.missao_texto).trim();
  historiaConteudo.valores = String(valores || '')
    .split(',')
    .map(v => v.trim())
    .filter(Boolean);

  memoryDataStore.set('historia', historiaConteudo);
  await persistDataStore();

  addFlash(req, 'Texto da página História atualizado com sucesso!', 'success');
  res.redirect('/admin/historia');
});

app.post('/admin/historia/marco/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const titulo = String(req.body.titulo || '').trim();
  const data = String(req.body.data || '').trim();
  const descricao = String(req.body.descricao || '').trim();

  if (!titulo || !data || !descricao) {
    addFlash(req, 'Preencha título, data e descrição do marco histórico.', 'warning');
    return res.redirect('/admin/historia');
  }

  historiaConteudo.marcos.push({
    id: Date.now(),
    titulo,
    data,
    descricao,
  });

  memoryDataStore.set('historia', historiaConteudo);
  await persistDataStore();

  addFlash(req, 'Novo marco adicionado à linha do tempo!', 'success');
  res.redirect('/admin/historia');
});

app.post('/admin/historia/marco/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = historiaConteudo.marcos.findIndex(m => m.id === id);

  if (index !== -1) {
    const titulo = historiaConteudo.marcos[index].titulo;
    historiaConteudo.marcos.splice(index, 1);
    memoryDataStore.set('historia', historiaConteudo);
    await persistDataStore();
    addFlash(req, `Marco "${titulo}" removido da linha do tempo.`, 'warning');
  }

  res.redirect('/admin/historia');
});

// 11. Gestão do Estatuto Social
app.get('/admin/estatuto', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const capitulosOrdenados = [...capitulosEstatuto].sort((a, b) => a.ordem - b.ordem || a.numero - b.numero);

  res.render('admin/estatuto', {
    title: 'Estatuto Social - Gestão ASSGA',
    activePage: 'admin_estatuto',
    bodyClass: 'admin-theme',
    activeAdminTab: 'estatuto',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    capitulos: capitulosOrdenados,
  });
});

app.post('/admin/estatuto/capitulo/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const numero = Number(req.body.numero) || capitulosEstatuto.length + 1;
  const titulo = String(req.body.titulo || '').trim();

  if (!titulo) {
    addFlash(req, 'Informe o título do capítulo.', 'warning');
    return res.redirect('/admin/estatuto');
  }

  capitulosEstatuto.push({
    id: Date.now(),
    numero,
    titulo,
    ordem: capitulosEstatuto.length + 1,
    artigos: [],
  });

  memoryDataStore.set('estatuto', capitulosEstatuto);
  await persistDataStore();

  addFlash(req, `Capítulo ${numero} adicionado ao Estatuto!`, 'success');
  res.redirect('/admin/estatuto');
});

app.post('/admin/estatuto/capitulo/:id/editar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const cap = capitulosEstatuto.find(c => c.id === id);

  if (cap) {
    cap.numero = Number(req.body.numero) || cap.numero;
    cap.titulo = String(req.body.titulo || cap.titulo).trim();
    memoryDataStore.set('estatuto', capitulosEstatuto);
    await persistDataStore();
    addFlash(req, `Capítulo ${cap.numero} atualizado com sucesso!`, 'success');
  }

  res.redirect('/admin/estatuto');
});

app.post('/admin/estatuto/capitulo/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = capitulosEstatuto.findIndex(c => c.id === id);

  if (index !== -1) {
    const titulo = capitulosEstatuto[index].titulo;
    capitulosEstatuto.splice(index, 1);
    memoryDataStore.set('estatuto', capitulosEstatuto);
    await persistDataStore();
    addFlash(req, `Capítulo "${titulo}" removido do Estatuto.`, 'warning');
  }

  res.redirect('/admin/estatuto');
});

app.post('/admin/estatuto/capitulo/:capituloId/artigo/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const capituloId = Number(req.params.capituloId);
  const cap = capitulosEstatuto.find(c => c.id === capituloId);

  if (!cap) {
    addFlash(req, 'Capítulo não encontrado.', 'danger');
    return res.redirect('/admin/estatuto');
  }

  const numero = Number(req.body.numero) || 1;
  const texto = String(req.body.texto || '').trim();
  const paragrafoUnico = String(req.body.paragrafo_unico || '').trim();

  if (!texto) {
    addFlash(req, 'Informe o texto do artigo.', 'warning');
    return res.redirect('/admin/estatuto');
  }

  cap.artigos.push({
    id: Date.now(),
    capitulo_id: cap.id,
    numero,
    texto,
    paragrafo_unico: paragrafoUnico || undefined,
  });

  memoryDataStore.set('estatuto', capitulosEstatuto);
  await persistDataStore();

  addFlash(req, `Artigo ${numero}º adicionado ao Capítulo ${cap.numero}!`, 'success');
  res.redirect('/admin/estatuto');
});

app.post('/admin/estatuto/capitulo/:capituloId/artigo/:artigoId/editar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const capituloId = Number(req.params.capituloId);
  const artigoId = Number(req.params.artigoId);
  const cap = capitulosEstatuto.find(c => c.id === capituloId);
  const art = cap?.artigos.find(a => a.id === artigoId);

  if (art) {
    art.numero = Number(req.body.numero) || art.numero;
    art.texto = String(req.body.texto || art.texto).trim();
    const paragrafoUnico = String(req.body.paragrafo_unico || '').trim();
    art.paragrafo_unico = paragrafoUnico || undefined;
    memoryDataStore.set('estatuto', capitulosEstatuto);
    await persistDataStore();
    addFlash(req, `Artigo ${art.numero}º atualizado com sucesso!`, 'success');
  }

  res.redirect('/admin/estatuto');
});

app.post('/admin/estatuto/capitulo/:capituloId/artigo/:artigoId/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const capituloId = Number(req.params.capituloId);
  const artigoId = Number(req.params.artigoId);
  const cap = capitulosEstatuto.find(c => c.id === capituloId);

  if (cap) {
    const index = cap.artigos.findIndex(a => a.id === artigoId);
    if (index !== -1) {
      const numero = cap.artigos[index].numero;
      cap.artigos.splice(index, 1);
      memoryDataStore.set('estatuto', capitulosEstatuto);
      await persistDataStore();
      addFlash(req, `Artigo ${numero}º removido com sucesso.`, 'warning');
    }
  }

  res.redirect('/admin/estatuto');
});

// 12. Gestão da Diretoria Executiva
app.get('/admin/diretoria', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const membrosOrdenados = [...membrosDiretoria].sort((a, b) => a.ordem - b.ordem);

  res.render('admin/diretoria', {
    title: 'Diretoria Executiva - Gestão ASSGA',
    activePage: 'admin_diretoria',
    bodyClass: 'admin-theme',
    activeAdminTab: 'diretoria',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    membros: membrosOrdenados,
  });
});

app.post('/admin/diretoria/novo', upload.single('foto'), async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const { nome, cargo, gestao, email, telefone, bio, ordem, foto_url, ativa } = req.body;
  const fotoUrlFinal = await resolveFotoUrl(req.file, foto_url || '/imagens/avatar-padrao.jpg');

  membrosDiretoria.push({
    id: Date.now(),
    ordem: Number(ordem) || membrosDiretoria.length + 1,
    cargo: String(cargo || 'Membro da Diretoria').trim(),
    nome: String(nome || 'Novo Membro').trim(),
    gestao: String(gestao || '2024-2028').trim(),
    email: String(email || '').trim(),
    telefone: String(telefone || '').trim(),
    bio: String(bio || '').trim(),
    foto_url: fotoUrlFinal,
    ativa: ativa === 'on' || ativa === 'true' || ativa === undefined,
  });

  memoryDataStore.set('diretoria', membrosDiretoria);
  await persistDataStore();

  addFlash(req, 'Membro da diretoria adicionado com sucesso!', 'success');
  res.redirect('/admin/diretoria');
});

app.post('/admin/diretoria/:id/editar', upload.single('foto'), async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const membro = membrosDiretoria.find(m => m.id === id);

  if (membro) {
    membro.ordem = Number(req.body.ordem) || membro.ordem;
    membro.cargo = String(req.body.cargo || membro.cargo).trim();
    membro.nome = String(req.body.nome || membro.nome).trim();
    membro.gestao = String(req.body.gestao || membro.gestao).trim();
    membro.email = String(req.body.email ?? membro.email).trim();
    membro.telefone = String(req.body.telefone ?? membro.telefone).trim();
    membro.bio = String(req.body.bio ?? membro.bio).trim();
    membro.foto_url = await resolveFotoUrl(req.file, req.body.foto_url || membro.foto_url);
    membro.ativa = req.body.ativa === 'on' || req.body.ativa === 'true';

    memoryDataStore.set('diretoria', membrosDiretoria);
    await persistDataStore();
    addFlash(req, `Dados de ${membro.nome} atualizados com sucesso!`, 'success');
  }

  res.redirect('/admin/diretoria');
});

app.post('/admin/diretoria/:id/toggle', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const membro = membrosDiretoria.find(m => m.id === id);

  if (membro) {
    membro.ativa = membro.ativa === false ? true : false;
    memoryDataStore.set('diretoria', membrosDiretoria);
    await persistDataStore();
    addFlash(req, `${membro.nome} agora está ${membro.ativa ? 'Ativa' : 'Inativa'}.`, 'info');
  }

  res.redirect('/admin/diretoria');
});

app.post('/admin/diretoria/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = membrosDiretoria.findIndex(m => m.id === id);

  if (index !== -1) {
    const nome = membrosDiretoria[index].nome;
    membrosDiretoria.splice(index, 1);
    memoryDataStore.set('diretoria', membrosDiretoria);
    await persistDataStore();
    addFlash(req, `Membro ${nome} removido da diretoria.`, 'warning');
  }

  res.redirect('/admin/diretoria');
});

// 13. Gestão de Modalidades Esportivas
app.get('/admin/esportes', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  res.render('admin/esportes', {
    title: 'Departamento Esportivo - Gestão ASSGA',
    activePage: 'admin_esportes',
    bodyClass: 'admin-theme',
    activeAdminTab: 'esportes',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    modalidades,
  });
});

app.post('/admin/esportes/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const { nome, categoria, icone, dias_treino, local_treino, responsavel, descricao, ativa } = req.body;

  modalidades.unshift({
    id: Date.now(),
    nome: String(nome || 'Nova Modalidade').trim(),
    categoria: String(categoria || 'Geral').trim(),
    icone: String(icone || 'fa-futbol').trim(),
    dias_treino: String(dias_treino || 'A definir').trim(),
    local_treino: String(local_treino || 'Sede da ASSGA').trim(),
    responsavel: String(responsavel || 'Equipe Técnica ASSGA').trim(),
    descricao: String(descricao || '').trim(),
    ativa: ativa === 'on' || ativa === 'true' || ativa === undefined,
  });

  await persistDataStore();
  addFlash(req, 'Nova modalidade esportiva cadastrada com sucesso!', 'success');
  res.redirect('/admin/esportes');
});

app.post('/admin/esportes/:id/editar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const mod = modalidades.find(m => m.id === id);

  if (mod) {
    mod.nome = String(req.body.nome || mod.nome).trim();
    mod.categoria = String(req.body.categoria || mod.categoria).trim();
    mod.icone = String(req.body.icone || mod.icone).trim();
    mod.dias_treino = String(req.body.dias_treino || mod.dias_treino).trim();
    mod.local_treino = String(req.body.local_treino || mod.local_treino).trim();
    mod.responsavel = String(req.body.responsavel || mod.responsavel).trim();
    mod.descricao = String(req.body.descricao ?? mod.descricao).trim();
    mod.ativa = req.body.ativa === 'on' || req.body.ativa === 'true';

    await persistDataStore();
    addFlash(req, `Modalidade "${mod.nome}" atualizada com sucesso!`, 'success');
  }

  res.redirect('/admin/esportes');
});

app.post('/admin/esportes/:id/toggle', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const mod = modalidades.find(m => m.id === id);

  if (mod) {
    mod.ativa = !mod.ativa;
    await persistDataStore();
    addFlash(req, `Modalidade "${mod.nome}" ${mod.ativa ? 'ativada' : 'ocultada'} no portal.`, 'info');
  }

  res.redirect('/admin/esportes');
});

app.post('/admin/esportes/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = modalidades.findIndex(m => m.id === id);

  if (index !== -1) {
    const nome = modalidades[index].nome;
    modalidades.splice(index, 1);
    await persistDataStore();
    addFlash(req, `Modalidade "${nome}" removida com sucesso.`, 'warning');
  }

  res.redirect('/admin/esportes');
});

// 12.1. Gestão de PIX e Comprovantes
app.get('/admin/pix', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const statusFiltro = asSingleString(req.query.status).trim();
  const busca = asSingleString(req.query.busca).trim().toLowerCase();

  let lista = [...comprovantesPix];
  if (statusFiltro) {
    lista = lista.filter(c => c.status === statusFiltro);
  }
  if (busca) {
    lista = lista.filter(
      c =>
        c.identificador.toLowerCase().includes(busca) ||
        (c.associado_nome || '').toLowerCase().includes(busca) ||
        (c.observacoes || '').toLowerCase().includes(busca)
    );
  }

  res.render('admin/pix', {
    title: 'Gestão PIX e Comprovantes - Administração ASSGA',
    activePage: 'admin_pix',
    bodyClass: 'admin-theme',
    activeAdminTab: 'pix',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    pixConfig: assgaConfig,
    comprovantes: lista,
    allComprovantesCount: comprovantesPix.length,
    associados,
    statusFiltro,
    busca,
  });
});

app.post('/admin/pix/config', upload.single('qrcode_imagem'), async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const tipoChave = asSingleString(req.body.tipo_chave_pix).trim();
  const chavePix = asSingleString(req.body.chave_pix).trim();
  const favorecidoPix = asSingleString(req.body.favorecido_pix).trim();
  const cnpj = asSingleString(req.body.cnpj).trim();
  const valorRaw = asSingleString(req.body.valor_mensalidade).replace(',', '.').trim();
  const whatsappRaw = asSingleString(req.body.whatsapp).replace(/\D/g, '');
  const removerQrcode = asSingleString(req.body.remover_qrcode).trim();
  const qrcodeUrlBody = asSingleString(req.body.qrcode_pix_url).trim();

  if (tipoChave) assgaConfig.tipo_chave_pix = tipoChave;
  if (chavePix) assgaConfig.chave_pix = chavePix;
  if (favorecidoPix) assgaConfig.favorecido_pix = favorecidoPix;
  if (cnpj) assgaConfig.cnpj = cnpj;

  const parsedValor = Number(valorRaw);
  if (!Number.isNaN(parsedValor) && parsedValor > 0) {
    assgaConfig.valor_mensalidade = parsedValor;
  }

  if (whatsappRaw) {
    assgaConfig.whatsapp = whatsappRaw;
  }

  if (req.file) {
    if (isCloudPersistenceEnabled()) {
      const content = await fs.promises.readFile(req.file.path);
      const cloudUrl = await saveCloudImage(req.file.filename, req.file.mimetype, content);
      assgaConfig.qrcode_pix_url = cloudUrl || `/imagens/uploads/${req.file.filename}`;
    } else {
      assgaConfig.qrcode_pix_url = `/imagens/uploads/${req.file.filename}`;
    }
  } else if (removerQrcode === '1' || removerQrcode === 'on') {
    assgaConfig.qrcode_pix_url = '';
  } else if (req.body.qrcode_pix_url !== undefined) {
    assgaConfig.qrcode_pix_url = qrcodeUrlBody;
  }

  memoryDataStore.set('config', assgaConfig);
  await persistDataStore();
  addFlash(req, 'Configurações oficiais do PIX atualizadas com sucesso!', 'success');
  res.redirect('/admin/pix');
});

app.post('/admin/pix/:id/status', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const comp = comprovantesPix.find(c => c.id === id);

  if (comp) {
    const nextStatus = asSingleString(req.body.status).trim() as 'Pendente' | 'Confirmado' | 'Rejeitado';
    const assocIdRaw = Number(req.body.associado_id);

    if (assocIdRaw > 0) {
      const assoc = associados.find(a => a.id === assocIdRaw);
      if (assoc) {
        comp.associado_id = assoc.id;
        comp.associado_nome = assoc.nome;
      }
    }

    if (nextStatus === 'Pendente' || nextStatus === 'Confirmado' || nextStatus === 'Rejeitado') {
      const wasConfirmed = comp.status === 'Confirmado';
      comp.status = nextStatus;

      if (nextStatus === 'Confirmado' && !wasConfirmed && comp.associado_id) {
        const exists = mensalidades.some(
          m =>
            m.associado_id === comp.associado_id &&
            m.mes_referencia === comp.mes_referencia &&
            m.ano_referencia === comp.ano_referencia &&
            m.status === 'Pago' &&
            m.metodo === 'PIX'
        );
        if (!exists) {
          mensalidades.unshift({
            id: Date.now(),
            associado_id: comp.associado_id,
            mes_referencia: comp.mes_referencia,
            ano_referencia: comp.ano_referencia,
            valor: comp.valor,
            data_pagamento: new Date().toISOString().split('T')[0],
            status: 'Pago',
            metodo: 'PIX',
            observacoes: comp.observacoes || 'Confirmado via Painel PIX',
          });
        }
      }

      await persistDataStore();
      addFlash(
        req,
        `Comprovante atualizado para "${nextStatus}".`,
        nextStatus === 'Confirmado' ? 'success' : nextStatus === 'Rejeitado' ? 'warning' : 'info'
      );
    }
  }

  res.redirect('/admin/pix');
});

app.post('/admin/pix/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = comprovantesPix.findIndex(c => c.id === id);

  if (index !== -1) {
    comprovantesPix.splice(index, 1);
    await persistDataStore();
    addFlash(req, 'Comprovante PIX removido com sucesso.', 'warning');
  }

  res.redirect('/admin/pix');
});

app.post('/admin/pix/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const assocIdRaw = Number(req.body.associado_id);
  const assoc = assocIdRaw > 0 ? associados.find(a => a.id === assocIdRaw) : undefined;
  const identificadorInput = asSingleString(req.body.identificador).trim();
  const identificador = identificadorInput || assoc?.matricula || assoc?.nome || 'Não informado';
  const mesRef = Number(req.body.mes_referencia) || 9;
  const anoRef = Number(req.body.ano_referencia) || 2026;
  const valorParsed = Number(asSingleString(req.body.valor).replace(',', '.'));
  const valor = !Number.isNaN(valorParsed) && valorParsed > 0 ? valorParsed : Number(assgaConfig.valor_mensalidade) || 25.00;
  const statusRaw = asSingleString(req.body.status).trim();
  const status: 'Pendente' | 'Confirmado' | 'Rejeitado' =
    statusRaw === 'Confirmado' || statusRaw === 'Rejeitado' ? statusRaw : 'Pendente';
  const obs = asSingleString(req.body.observacoes).trim() || undefined;
  const baseId = Date.now();

  comprovantesPix.unshift({
    id: baseId,
    identificador,
    associado_id: assoc?.id,
    associado_nome: assoc?.nome,
    mes_referencia: mesRef,
    ano_referencia: anoRef,
    valor,
    observacoes: obs,
    status,
    criado_em: new Date().toISOString(),
  });

  if (status === 'Confirmado' && assoc) {
    mensalidades.unshift({
      id: baseId + 1,
      associado_id: assoc.id,
      mes_referencia: mesRef,
      ano_referencia: anoRef,
      valor,
      data_pagamento: new Date().toISOString().split('T')[0],
      status: 'Pago',
      metodo: 'PIX',
      observacoes: obs || 'Cadastrado via Painel PIX',
    });
  }

  await persistDataStore();
  addFlash(req, 'Comprovante PIX cadastrado com sucesso!', 'success');
  res.redirect('/admin/pix');
});

// 12.2. Gestão de Logo, Favicon, Cabeçalho e Rodapé do Portal
async function saveUploadedImageFile(file: Express.Multer.File): Promise<string> {
  if (isCloudPersistenceEnabled()) {
    const content = await fs.promises.readFile(file.path);
    const cloudUrl = await saveCloudImage(file.filename, file.mimetype, content);
    if (cloudUrl) return cloudUrl;
  }
  return `/imagens/uploads/${file.filename}`;
}

app.get('/admin/layout', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  res.render('admin/layout_site', {
    title: 'Logo, Favicon, Cabeçalho e Rodapé - Administração ASSGA',
    activePage: 'admin_layout',
    bodyClass: 'admin-theme',
    activeAdminTab: 'layout',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    siteConfig: assgaConfig,
    identidadeItens: identidadeVisualItens,
  });
});

app.post(
  '/admin/layout',
  upload.fields([
    { name: 'logo_imagem', maxCount: 1 },
    { name: 'favicon_imagem', maxCount: 1 },
  ]),
  async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;

    const sigla = asSingleString(req.body.sigla).trim();
    const subtituloPortal = asSingleString(req.body.subtitulo_portal).trim();
    const logoUrlBody = asSingleString(req.body.logo_url).trim();
    const faviconUrlBody = asSingleString(req.body.favicon_url).trim();
    const rodapeTitulo = asSingleString(req.body.rodape_titulo).trim();
    const rodapeDescricao = asSingleString(req.body.rodape_descricao).trim();
    const email = asSingleString(req.body.email).trim();
    const telefone = asSingleString(req.body.telefone).trim();
    const endereco = asSingleString(req.body.endereco).trim();
    const cnpj = asSingleString(req.body.cnpj).trim();
    const whatsappRaw = asSingleString(req.body.whatsapp).replace(/\D/g, '');
    const instagram = asSingleString(req.body.instagram).trim();
    const youtube = asSingleString(req.body.youtube).trim();
    const rodapeCopyright = asSingleString(req.body.rodape_copyright).trim();

    if (sigla) assgaConfig.sigla = sigla;
    if (req.body.subtitulo_portal !== undefined) assgaConfig.subtitulo_portal = subtituloPortal || 'Portal dos Surdos';
    if (rodapeTitulo) assgaConfig.rodape_titulo = rodapeTitulo;
    if (rodapeDescricao) assgaConfig.rodape_descricao = rodapeDescricao;
    if (email) assgaConfig.email = email;
    if (telefone) assgaConfig.telefone = telefone;
    if (endereco) assgaConfig.endereco = endereco;
    if (cnpj) assgaConfig.cnpj = cnpj;
    if (req.body.whatsapp !== undefined) assgaConfig.whatsapp = whatsappRaw;
    if (req.body.instagram !== undefined) assgaConfig.instagram = instagram;
    if (req.body.youtube !== undefined) assgaConfig.youtube = youtube;
    if (rodapeCopyright) assgaConfig.rodape_copyright = rodapeCopyright;

    const files = (req.files || {}) as Record<string, Express.Multer.File[]>;
    const logoFile = files.logo_imagem?.[0];
    const faviconFile = files.favicon_imagem?.[0];

    if (logoFile) {
      assgaConfig.logo_url = await saveUploadedImageFile(logoFile);
    } else if (req.body.logo_url !== undefined) {
      assgaConfig.logo_url = logoUrlBody;
    }

    if (faviconFile) {
      assgaConfig.favicon_url = await saveUploadedImageFile(faviconFile);
    } else if (req.body.favicon_url !== undefined) {
      assgaConfig.favicon_url = faviconUrlBody;
    }

    memoryDataStore.set('config', assgaConfig);
    await persistDataStore();
    addFlash(req, 'Logo, Favicon, cabeçalho e rodapé atualizados com sucesso!', 'success');
    res.redirect('/admin/layout');
  }
);

app.post('/admin/layout/identidade/novo', upload.single('imagem'), async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const tipoRaw = asSingleString(req.body.tipo).trim();
  const tipo: 'logo' | 'favicon' = tipoRaw === 'favicon' ? 'favicon' : 'logo';
  const nome = asSingleString(req.body.nome).trim() || (tipo === 'favicon' ? 'Favicon ASSGA' : 'Logo ASSGA');
  const imagemUrlBody = asSingleString(req.body.imagem_url).trim();
  const ativarAgora = req.body.ativar_agora === 'on' || req.body.ativar_agora === 'true' || req.body.ativar_agora === '1';

  let imagemUrl = imagemUrlBody;
  if (req.file) {
    imagemUrl = await saveUploadedImageFile(req.file);
  }

  if (!imagemUrl) {
    addFlash(req, 'Envie uma imagem ou informe a URL para cadastrar o Logo/Favicon.', 'warning');
    return res.redirect('/admin/layout');
  }

  identidadeVisualItens.unshift({
    id: Date.now(),
    tipo,
    nome,
    imagem_url: imagemUrl,
    criado_em: new Date().toISOString(),
  });

  if (ativarAgora) {
    if (tipo === 'logo') {
      assgaConfig.logo_url = imagemUrl;
    } else {
      assgaConfig.favicon_url = imagemUrl;
    }
    memoryDataStore.set('config', assgaConfig);
  }

  await persistDataStore();
  addFlash(
    req,
    `${tipo === 'logo' ? 'Logo' : 'Favicon'} "${nome}" cadastrado com sucesso${ativarAgora ? ' e ativado no site' : ''}!`,
    'success'
  );
  res.redirect('/admin/layout');
});

app.post('/admin/layout/identidade/:id/ativar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const item = identidadeVisualItens.find(i => i.id === id);

  if (item) {
    if (item.tipo === 'logo') {
      assgaConfig.logo_url = item.imagem_url;
    } else {
      assgaConfig.favicon_url = item.imagem_url;
    }
    memoryDataStore.set('config', assgaConfig);
    await persistDataStore();
    addFlash(req, `${item.tipo === 'logo' ? 'Logo' : 'Favicon'} "${item.nome}" definido como ativo!`, 'success');
  }

  res.redirect('/admin/layout');
});

app.post('/admin/layout/identidade/:id/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const index = identidadeVisualItens.findIndex(i => i.id === id);

  if (index !== -1) {
    const removed = identidadeVisualItens[index];
    identidadeVisualItens.splice(index, 1);

    if (removed.tipo === 'logo' && assgaConfig.logo_url === removed.imagem_url) {
      assgaConfig.logo_url = '';
    }
    if (removed.tipo === 'favicon' && assgaConfig.favicon_url === removed.imagem_url) {
      assgaConfig.favicon_url = '';
    }

    memoryDataStore.set('config', assgaConfig);
    await persistDataStore();
    addFlash(req, `${removed.tipo === 'logo' ? 'Logo' : 'Favicon'} "${removed.nome}" removido com sucesso.`, 'warning');
  }

  res.redirect('/admin/layout');
});

app.post('/admin/layout/logo/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  assgaConfig.logo_url = '';
  memoryDataStore.set('config', assgaConfig);
  await persistDataStore();
  addFlash(req, 'Logo ativa removida do cabeçalho do site.', 'warning');
  res.redirect('/admin/layout');
});

app.post('/admin/layout/favicon/excluir', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  assgaConfig.favicon_url = '';
  memoryDataStore.set('config', assgaConfig);
  await persistDataStore();
  addFlash(req, 'Favicon ativo removido do site.', 'warning');
  res.redirect('/admin/layout');
});

// 12.3. Gestão de Acessos do Portal (CPF e Senha)
app.get('/admin/acessos', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const busca = asSingleString(req.query.busca).trim().toLowerCase();
  const buscaDigits = busca.replace(/\D/g, '');
  const statusSenha = asSingleString(req.query.status_senha).trim();

  let lista = [...associados];
  if (busca) {
    lista = lista.filter(
      a =>
        a.nome.toLowerCase().includes(busca) ||
        a.cpf.toLowerCase().includes(busca) ||
        (buscaDigits.length >= 3 && a.cpf.replace(/\D/g, '').includes(buscaDigits))
    );
  }
  if (statusSenha === 'definida') {
    lista = lista.filter(a => Boolean(a.senha_hash));
  } else if (statusSenha === 'sem_senha') {
    lista = lista.filter(a => !a.senha_hash);
  }

  const totalComSenha = associados.filter(a => Boolean(a.senha_hash)).length;
  const totalSemSenha = associados.length - totalComSenha;

  res.render('admin/acessos', {
    title: 'Acessos (CPF e Senha) - Administração ASSGA',
    activePage: 'admin_acessos',
    bodyClass: 'admin-theme',
    activeAdminTab: 'acessos',
    totalAssociados: associados.length,
    totalMensalidades: mensalidades.length,
    totalCarteirinhas: carteirinhas.length,
    totalEventos: eventos.length,
    associados: lista,
    totalComSenha,
    totalSemSenha,
    busca,
    statusSenha,
  });
});

app.post('/admin/acessos/novo', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const nome = asSingleString(req.body.nome).trim();
  const cpf = asSingleString(req.body.cpf).trim();
  const senha = asSingleString(req.body.senha);
  const telefone = asSingleString(req.body.telefone).trim();
  const categoria = asSingleString(req.body.categoria).trim() || 'Sócio Atleta';

  if (!nome || !cpf || !senha) {
    addFlash(req, 'Preencha Nome, CPF e Senha para cadastrar o acesso.', 'warning');
    return res.redirect('/admin/acessos');
  }

  if (findAssociadoPorCpf(cpf)) {
    addFlash(req, 'Já existe um associado cadastrado com este CPF.', 'danger');
    return res.redirect('/admin/acessos');
  }

  const novoId = Date.now();
  const seq = String(associados.length + 1).padStart(3, '0');
  const novaMatricula = `ASG-2026-${seq}`;

  associados.unshift({
    id: novoId,
    matricula: novaMatricula,
    nome,
    email: '',
    telefone,
    cpf,
    rg: '',
    data_nascimento: '2000-01-01',
    tipo_sanguineo: (() => {
      const validos = new Set(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']);
      const v = asSingleString(req.body.tipo_sanguineo).trim().toUpperCase();
      return validos.has(v) ? v : '';
    })(),
    data_filiacao: new Date().toISOString().split('T')[0],
    categoria,
    status: 'Ativo',
    validade_carteirinha: '2026-12-31',
    cidade: 'São Gonçalo do Amarante',
    estado: 'RN',
    identidade_surda: 'Surdo(a)',
    foto_url: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=400&auto=format&fit=crop&q=80',
    senha_hash: hashAssociadoSenha(senha),
  });

  const randomHex = Math.random().toString(36).substring(2, 8).toUpperCase();
  carteirinhas.unshift({
    id: novoId,
    associado_id: novoId,
    codigo_autenticacao: `ASSGA-2026-${seq}-AUTH-${randomHex}`,
    data_emissao: new Date().toISOString().split('T')[0],
    data_validade: '2026-12-31',
    via: 1,
    ativa: true,
  });

  await persistDataStore();
  addFlash(req, `Acesso (CPF e senha) cadastrado para ${nome}!`, 'success');
  res.redirect('/admin/acessos');
});

app.post('/admin/acessos/:id/salvar', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const assoc = associados.find(a => a.id === id);

  if (assoc) {
    const novoCpf = asSingleString(req.body.cpf).trim();
    const novaSenha = asSingleString(req.body.senha);

    if (novoCpf) {
      assoc.cpf = novoCpf;
    }
    if (novaSenha) {
      assoc.senha_hash = hashAssociadoSenha(novaSenha);
    }

    await persistDataStore();
    addFlash(req, `CPF/senha de ${assoc.nome} atualizados com sucesso!`, 'success');
  } else {
    addFlash(req, 'Associado não encontrado.', 'danger');
  }

  res.redirect('/admin/acessos');
});

app.post('/admin/acessos/:id/remover-senha', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  const assoc = associados.find(a => a.id === id);

  if (assoc) {
    delete assoc.senha_hash;
    await persistDataStore();
    addFlash(req, `Senha de acesso removida para ${assoc.nome}.`, 'warning');
  }

  res.redirect('/admin/acessos');
});

// API Routes
// 13. Health API
app.get('/api/health', (req: Request, res: Response) => {
  res.json({
    status: 'ok',
    app: 'ASSGA - Associação dos Surdos',
    version: '2.0.0',
    timestamp: Date.now(),
  });
});

// 14. Welcome API
app.get('/api/welcome', (req: Request, res: Response) => {
  res.json({ greeting: 'Olá, ASSGA! Bem-vindo ao portal oficial.' });
});

app.get('/api/data', (req: Request, res: Response) => {
  const collection = String(req.query?.collection || '').trim().toLowerCase();
  if (collection === 'socios' || collection === 'inscricoes') {
    return res.status(403).json({ error: 'Acesso restrito. Dados pessoais não são públicos.' });
  }
  if (!collection) {
    return res.json(Object.fromEntries(memoryDataStore));
  }
  const data = memoryDataStore.get(collection);
  if (!data) {
    return res.status(404).json({ error: 'Coleção não encontrada.' });
  }
  return res.json(data);
});

app.post('/api/data', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const collection = String(req.query?.collection || '').trim().toLowerCase();
  if (!collection) {
    return res.status(400).json({ error: 'Parâmetro collection é obrigatório.' });
  }
  memoryDataStore.set(collection, req.body);
  await persistDataStore();
  res.json({ status: 'ok', collection });
});

app.post('/contato', async (req: Request, res: Response) => {
  const nome = String(req.body?.nome || '').trim();
  const email = String(req.body?.email || '').trim();
  const telefone = String(req.body?.telefone || '').trim();
  const mensagem = String(req.body?.mensagem || '').trim();

  if (!nome || !email || !telefone || !mensagem) {
    addFlash(req, 'Preencha todos os campos do formulário de contato.', 'warning');
    return res.redirect('/');
  }

  contatos.unshift({
    id: Date.now(),
    nome,
    email,
    telefone,
    mensagem,
    criado_em: new Date().toISOString(),
  });
  await persistDataStore();

  addFlash(req, 'Mensagem enviada com sucesso. Nossa equipe entrará em contato em breve.', 'success');
  res.redirect('/');
});

app.post('/voluntario', async (req: Request, res: Response) => {
  const nome = String(req.body?.nome || '').trim();
  const email = String(req.body?.email || '').trim();
  const telefone = String(req.body?.telefone || '').trim();
  const idade = String(req.body?.idade || '').trim();
  const mensagem = String(req.body?.mensagem || '').trim();

  if (!nome || !email || !telefone || !idade || !mensagem) {
    addFlash(req, 'Preencha todos os campos para se voluntariar.', 'warning');
    return res.redirect('/');
  }

  voluntarios.unshift({
    id: Date.now(),
    nome,
    email,
    telefone,
    idade,
    mensagem,
    criado_em: new Date().toISOString(),
  });
  await persistDataStore();

  addFlash(req, 'Sua vontade de ajudar foi registrada com sucesso. Em breve a ASSGA entrará em contato.', 'success');
  res.redirect('/');
});

// 16. Assistente Virtual LIBRAS / Gemini API
app.post('/api/assistente-libras', async (req: Request, res: Response) => {
  const { message } = req.body || {};
  if (!message || typeof message !== 'string') {
    return res.status(400).json({ error: 'Mensagem é obrigatória.' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    // Intelligent fallback responses about ASSGA when API key is not configured
    const lower = message.toLowerCase();
    let fallbackReply = 'Olá! Sou o Assistente da ASSGA. Posso te ajudar com informações sobre a emissão de carteirinha, treinos esportivos, estatuto e eventos da nossa associação.';

    if (lower.includes('carteirinha') || lower.includes('crachá') || lower.includes('emissão')) {
      fallbackReply = 'A carteirinha oficial da ASSGA pode ser emitida diretamente pelo portal no menu "Carteirinha" ou pelo painel do associado. Ela conta com validação eletrônica por QR Code e dados oficiais para impressão frente e verso!';
    } else if (lower.includes('treino') || lower.includes('futsal') || lower.includes('esporte') || lower.includes('horário')) {
      fallbackReply = 'Os treinos de futsal acontecem às terças e quintas-feiras às 19:30 no Ginásio Municipal de São Gonçalo do Amarante. Também temos modalidades de voleibol, atletismo e jogos de mesa!';
    } else if (lower.includes('pix') || lower.includes('mensalidade') || lower.includes('pagamento') || lower.includes('valor')) {
      fallbackReply = 'A mensalidade social é de R$ 25,00. Nossa chave oficial PIX (e-mail) é: Polyanabritoflamengobeatriz@gmail.com. Você pode enviar o comprovante diretamente pelo menu "PIX".';
    } else if (lower.includes('contato') || lower.includes('telefone') || lower.includes('whatsapp') || lower.includes('endereço')) {
      fallbackReply = 'Você pode falar com a diretoria da ASSGA pelo WhatsApp (84) 99698-1248 ou pelo e-mail assgar2019@gmail.com. Estamos em São Gonçalo do Amarante - RN!';
    }

    return res.json({ reply: fallbackReply });
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const result = await ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: message,
      config: {
        systemInstruction:
          'Você é o Assistente Virtual Oficial da ASSGA (Associação de Surdos de São Gonçalo do Amarante - RN). ' +
          'A ASSGA promove o desporto dos surdos (futsal, voleibol, atletismo), cultura e cidadania em LIBRAS, emissão de carteirinha com QR Code e pagamentos via PIX. ' +
          'Responda em português brasileiro de forma acolhedora, objetiva, concisa e inclusiva.',
        temperature: 0.7,
      },
    });

    return res.json({
      reply: result.text || 'Não foi possível gerar uma resposta no momento.',
    });
  } catch (error: any) {
    return res.status(500).json({
      error: 'Erro no assistente',
      message: error?.message || 'Falha ao processar solicitação.',
    });
  }
});

app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  console.error('Request failed:', error);
  if (res.headersSent) return next(error);
  return res.status(500).send('A operação falhou ao acessar ou salvar os dados. Tente novamente.');
});

// Start the local HTTP server only for non-Vercel environments.
// On Vercel, the platform invokes the exported app as a serverless function.
if (!process.env.VERCEL) {
  void dataStoreReady
    .then(() => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`Portal ASSGA running on http://localhost:${PORT}`);
      });
    })
    .catch((error: unknown) => {
      console.error('Failed to initialize ASSGA data persistence:', error);
      process.exitCode = 1;
    });
}

export default app;
