const TOKEN_KEY = 'nexus_erp_jwt_token';
const USER_KEY = 'nexus_erp_user_data';
const CONNECTOR_ISSUE_KEY = 'nexus_protheus_connector_issue';

export interface ConnectorIssue {
  message: string;
  occurredAt: string;
}

export interface AuthUser {
  id: number;
  uid: string;
  loginName: string;
  email?: string | null;
  name: string;
  role: 'ADMIN' | 'SUPERVISOR' | 'OPERATOR' | 'AUDITOR';
  department?: string | null;
  avatarUrl?: string | null;
}

export type FeedbackCategory = 'IDEA' | 'BUG' | 'QUESTION' | 'OTHER';
export type FeedbackStatus = 'NEW' | 'IN_REVIEW' | 'PLANNED' | 'COMPLETED' | 'DECLINED';
export interface FeedbackSubmission {
  id: number;
  category: FeedbackCategory;
  title: string;
  description: string;
  sourceScreen: string | null;
  status: FeedbackStatus;
  submitterUid: string;
  submitterName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProtheusSyncResult {
  batchId: number;
  batchCode: string;
  sourceType: 'REST_API' | 'FILE_IMPORT';
  entityType: string;
  totalRecordsProcessed: number;
  details: {
    products?: number;
    structures?: number;
    routings?: number;
    salesOrders?: number;
    productionOrders?: number;
    appointments?: number;
    resources?: number;
    commitments?: number;
  };
  errors: string[];
  createdAt: string;
}

export interface ProtheusMockValidationReport {
  mode: 'SIMULATION_READ_ONLY';
  status: 'READY' | 'LIMITED' | 'BLOCKED';
  connected: boolean;
  simulation: true;
  readOnly: true;
  connectsToProtheus: false;
  writesToApplication: false;
  databaseWritePerformed: false;
  checkedAt: string;
  datasets: Array<{
    entity: string;
    status: 'OK' | 'FAILED';
    sourceFile?: string;
    sourceSheet?: string;
    sourceRows?: number;
    firstPageRecords?: number;
    cursorPaginationVerified?: boolean;
    fields?: string[];
    error?: string;
  }>;
  limitations: Array<{ endpoint: string; message: string }>;
}

export interface ProtheusMockDataPage {
  mode: 'SIMULATION_READ_ONLY';
  entity: string;
  simulation: true;
  readOnly: true;
  writesToApplication: false;
  databaseWritePerformed: false;
  sourceFile: string;
  sourceSheet: string;
  sourceRows: number;
  page: number;
  pageSize: number;
  recordsReturned: number;
  nextCursor: string | null;
  records: Array<Record<string, unknown>>;
}

export interface ProtheusMockFlowCheck {
  mode: 'SIMULATION_DRY_RUN';
  status: 'READY' | 'BLOCKED';
  databaseWritePerformed: false;
  sourceConnection: string;
  datasets: Record<string, Record<string, unknown>>;
  checks: Record<string, Record<string, unknown>>;
  blockers: string[];
  warnings: string[];
}

export interface MirrorFreshness {
  status: 'FRESH' | 'STALE' | 'EMPTY';
  ageMinutes: number | null;
  staleThresholdMinutes: number;
  latestImportAt: string | null;
  latestBatchCode: string | null;
  latestEntityType: string | null;
  latestSourceType: string | null;
  latestRecordsCount: number | null;
}

export interface OccurrenceAnalyticsStats {
  period: {
    from: string | null;
    to: string | null;
    sector: string | null;
    type: string | null;
  };
  summary: {
    total: number;
    open: number;
    inProgress: number;
    resolved: number;
    cancelled: number;
    activeBacklog: number;
    recurrenceCount: number;
    recurrenceRatePercent: number | null;
    slaBreachedActive: number;
    slaCompliancePercent: number | null;
  };
  responseMetrics: {
    avgFirstResponseMinutes: number | null;
    medianFirstResponseMinutes: number | null;
    firstResponseSampleCount: number;
    avgMttrMinutes: number | null;
    medianMttrMinutes: number | null;
    mttrSampleCount: number;
  };
  backlogBySector: Array<{
    sector: string;
    open: number;
    inProgress: number;
    totalActive: number;
    slaBreached: number;
    avgAgeMinutes: number | null;
  }>;
  backlogByPriority: Array<{
    priority: string;
    totalActive: number;
    slaBreached: number;
  }>;
  byType: Array<{
    type: string;
    total: number;
    active: number;
    resolved: number;
  }>;
  topComponents: Array<{
    componentCode: string;
    total: number;
    active: number;
    recurrences: number;
    impactedOps: number;
  }>;
  topPvs: Array<{
    pvNumber: string;
    clienteNome: string | null;
    total: number;
    active: number;
    impactedOps: number;
  }>;
  weeklyTrend: Array<{
    week: string;
    opened: number;
    resolved: number;
  }>;
  mirrorFreshness: MirrorFreshness;
}

export interface OccurrenceImportRowPreview {
  rowNumber: number;
  validationStatus: 'VALID' | 'DUPLICATE' | 'ERROR';
  opFoundInMirror: boolean | null;
  duplicateOfCode: string | null;
  issues: string[];
  warnings: string[];
  normalized: {
    legacyCode: string | null;
    type: string;
    occurrenceType: string;
    sector: string;
    priority: string;
    status: string;
    numeroOp: string | null;
    pvNumber: string | null;
    parentProduct: string | null;
    componentCode: string | null;
    warehouse: string | null;
    currentBalance: string | null;
    description: string;
    openedAt: string;
  } | null;
}

export interface OccurrenceImportPreviewResult {
  delimiter: '\t' | ';' | ',';
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  errorCount: number;
  missingOpInMirrorCount: number;
  rows: OccurrenceImportRowPreview[];
}

export interface OccurrenceImportConfirmResult {
  insertedCount: number;
  skippedDuplicates: number;
  missingOpInMirrorCount: number;
  codes: string[];
}

class ApiService {
  private token: string | null = null;
  private user: AuthUser | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      this.token = sessionStorage.getItem(TOKEN_KEY);
      const userStr = sessionStorage.getItem(USER_KEY);
      if (userStr) {
        try {
          this.user = JSON.parse(userStr);
        } catch {
          this.user = null;
        }
      }
    }
  }

  public setSession(token: string, user: AuthUser) {
    this.token = token;
    this.user = user;
    if (typeof window !== 'undefined') {
      sessionStorage.setItem(TOKEN_KEY, token);
      sessionStorage.setItem(USER_KEY, JSON.stringify(user));
    }
  }

  public isLocalPreviewSession(): boolean {
    return !this.token || this.token === 'dev-preview' || this.user?.uid === 'dev-preview-admin';
  }

  private privateBlobCache = new Map<string, { blob: Blob; size: number }>();
  private privateBlobCacheBytes = 0;
  private inFlightBlobRequests = new Map<string, Promise<Blob>>();
  private static readonly MAX_PRIVATE_BLOB_CACHE_ITEMS = 60;
  private static readonly MAX_PRIVATE_BLOB_CACHE_BYTES = 25 * 1024 * 1024;

  public clearSession() {
    this.token = null;
    this.user = null;
    this.privateBlobCache.clear();
    this.privateBlobCacheBytes = 0;
    this.inFlightBlobRequests.clear();
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(USER_KEY);
    }
  }

  public getToken() {
    return this.token;
  }

  public getUser() {
    return this.user;
  }

  public isAuthenticated() {
    return !!this.token;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...((options.headers as Record<string, string>) || {}),
    };

    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    let response: Response;
    try {
      response = await fetch(`/api${endpoint}`, { ...options, headers });
    } catch (error) {
      if (endpoint.startsWith('/protheus/sync/')) {
        const message = 'Não foi possível conectar ao serviço de importação. Verifique a API e tente novamente em Configurações > Conectores Protheus.';
        this.saveConnectorIssue(message);
        throw new Error(message);
      }
      throw error;
    }

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const rawError = String(data?.error || '');
      const isTechnicalDatabaseError = /Failed query:|DrizzleQueryError|ECONNREFUSED|ECONNRESET|ETIMEDOUT|relation .* does not exist|column .* does not exist|SQLSTATE/i.test(rawError);
      const isProtheusImport = endpoint.startsWith('/protheus/sync/');
      const userMessage = isTechnicalDatabaseError
        ? 'Não foi possível consultar o espelho de produção. Verifique a conexão e as tabelas em Configurações > Conectores Protheus.'
        : isProtheusImport
          ? 'A importação não foi concluída. Revise o arquivo e o mapeamento em Configurações > Conectores Protheus.'
          : rawError || `Erro HTTP ${response.status}: ${response.statusText}`;

      if (isTechnicalDatabaseError || isProtheusImport) this.saveConnectorIssue(userMessage);
      throw new Error(userMessage);
    }

    if (endpoint.startsWith('/protheus/sync/')) {
      if (Array.isArray(data?.errors) && data.errors.length > 0) {
        this.saveConnectorIssue('A carga foi processada parcialmente. Confira os registros sinalizados em Configurações > Conectores Protheus.');
      } else {
        this.clearConnectorIssue();
      }
    }
    return data as T;
  }

  private saveConnectorIssue(message: string) {
    try {
      const issue: ConnectorIssue = { message, occurredAt: new Date().toISOString() };
      localStorage.setItem(CONNECTOR_ISSUE_KEY, JSON.stringify(issue));
    } catch { /* Storage is optional; the current request still reports the error. */ }
  }

  public getConnectorIssue(): ConnectorIssue | null {
    try {
      const raw = localStorage.getItem(CONNECTOR_ISSUE_KEY);
      if (!raw) return null;
      const issue = JSON.parse(raw) as ConnectorIssue;
      return typeof issue.message === 'string' && typeof issue.occurredAt === 'string' ? issue : null;
    } catch { return null; }
  }

  public clearConnectorIssue() {
    try { localStorage.removeItem(CONNECTOR_ISSUE_KEY); } catch { /* Storage is optional. */ }
  }

  // System
  public async getHealth() {
    const response = await fetch('/api/health', {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`API respondeu HTTP ${response.status}.`);
    const health = await response.json();
    if (health?.status !== 'online') throw new Error('API não está online.');
    return health as {
      status: 'online';
      databaseStatus?: 'online' | 'offline' | 'timeout';
      timestamp: string;
      service: string;
      version: string;
    };
  }

  public getStats() {
    return this.request<{
      totalProtheusPv: number;
      totalProtheusOp: number;
      totalProtheusProducts: number;
      totalProtheusBatches: number;
      totalProtheusStructures: number;
      totalProtheusRoutings: number;
      totalProtheusAppointments: number;
      latestProtheusImport: {
        batchCode: string;
        sourceType: string;
        entityType: string;
        recordsCount: number;
        status: string;
        createdAt: string | null;
      } | null;
      mirrorFreshness?: MirrorFreshness;
      organization: { id: number; name: string; tradeName: string | null; plantCode: string | null; timezone: string } | null;
    }>('/stats');
  }

  // Auth
  public async login(credentials: { loginName?: string; identifier?: string; password: string }) {
    const identifier = (credentials.identifier || credentials.loginName || '').trim();
    const result = await this.request<{ accessToken: string; user: AuthUser } | null>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        identifier,
        loginName: identifier,
        password: credentials.password,
      }),
    });
    if (!result || typeof result.accessToken !== 'string' || !result.accessToken || !result.user) {
      throw new Error('A API não retornou os dados da sessão. Verifique se o serviço e o banco de dados estão disponíveis e tente novamente.');
    }
    return result;
  }

  public changeOwnPassword(payload: { currentPassword: string; newPassword: string }) {
    return this.request<{ success: boolean; message: string }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public getOwnAvatar() { return this.request<{ avatarUrl: string | null }>('/auth/avatar'); }
  public updateOwnAvatar(avatarUrl: string | null) {
    return this.request<{ avatarUrl: string | null }>('/auth/avatar', { method: 'PUT', body: JSON.stringify({ avatarUrl }) });
  }

  public getAuthSetupStatus() {
    return this.request<{ setupRequired: boolean; bootstrapEnabled: boolean }>('/auth/setup-status');
  }

  public bootstrapAdmin(payload: { setupSecret: string; loginName: string; name: string; password: string }) {
    return this.request<{ accessToken: string; user: AuthUser } | null>('/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then((result) => {
      if (!result || typeof result.accessToken !== 'string' || !result.accessToken || !result.user) {
        throw new Error('A API não retornou os dados da sessão inicial. Verifique se o serviço e o banco de dados estão disponíveis e tente novamente.');
      }
      return result;
    });
  }

  public me() {
    return this.request<{ user: AuthUser }>('/auth/me');
  }

  public logout() {
    return this.request<{ message: string }>('/auth/logout', { method: 'POST' });
  }

  // Users
  public getUsers() {
    return this.request<any[]>('/users');
  }

  public createUser(userData: any) {
    return this.request<any>('/users', {
      method: 'POST',
      body: JSON.stringify(userData),
    });
  }

  public updateUser(id: number, userData: any) {
    return this.request<any>(`/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(userData),
    });
  }

  public resetUserPassword(id: number, password: string) {
    return this.request<{ success: boolean; message: string }>(`/users/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  }

  public deleteUser(id: number) {
    return this.request<{ success: boolean; message: string }>(`/users/${id}`, { method: 'DELETE' });
  }

  // Organization / Factory Profile
  public getOrg() {
    return this.request<any>('/org');
  }

  public updateOrg(data: any) {
    return this.request<any>('/org', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  public saveOrg(data: any) {
    return this.updateOrg(data);
  }

  // Inventory
  public getInventory() {
    return this.request<any[]>('/inventory');
  }

  public createInventoryItem(item: any) {
    return this.request<any>('/inventory', {
      method: 'POST',
      body: JSON.stringify(item),
    });
  }

  public updateInventoryItem(id: number, item: any) {
    return this.request<any>(`/inventory/${id}`, {
      method: 'PUT',
      body: JSON.stringify(item),
    });
  }

  public deleteInventoryItem(id: number) {
    return this.request<{ message: string }>(`/inventory/${id}`, { method: 'DELETE' });
  }

  // Production Orders (Local)
  public getProductionOrders() {
    return this.request<any[]>('/production-orders');
  }

  public createProductionOrder(order: any) {
    return this.request<any>('/production-orders', {
      method: 'POST',
      body: JSON.stringify(order),
    });
  }

  public updateProductionOrder(id: number, order: any) {
    return this.request<any>(`/production-orders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(order),
    });
  }

  public deleteProductionOrder(id: number) {
    return this.request<{ message: string }>(`/production-orders/${id}`, { method: 'DELETE' });
  }

  // Production Lines
  public getProductionLines() {
    return this.request<any[]>('/production-lines');
  }

  public createProductionLine(line: any) {
    return this.request<any>('/production-lines', {
      method: 'POST',
      body: JSON.stringify(line),
    });
  }

  public updateProductionLine(id: number, line: any) {
    return this.request<any>(`/production-lines/${id}`, {
      method: 'PUT',
      body: JSON.stringify(line),
    });
  }

  public deleteProductionLine(id: number) {
    return this.request<{ message: string }>(`/production-lines/${id}`, { method: 'DELETE' });
  }

  // Quality Inspections
  public getQualityInspections() {
    return this.request<any[]>('/quality');
  }

  public createQualityInspection(inspection: any) {
    return this.request<any>('/quality', {
      method: 'POST',
      body: JSON.stringify(inspection),
    });
  }

  public deleteQualityInspection(id: number) {
    return this.request<{ message: string }>(`/quality/${id}`, { method: 'DELETE' });
  }

  // Integrations
  public getIntegrations() {
    return this.request<any[]>('/integrations');
  }

  public createIntegration(integration: any) {
    return this.request<any>('/integrations', {
      method: 'POST',
      body: JSON.stringify(integration),
    });
  }

  public updateIntegration(id: number, integration: any) {
    return this.request<any>(`/integrations/${id}`, {
      method: 'PUT',
      body: JSON.stringify(integration),
    });
  }

  public deleteIntegration(id: number) {
    return this.request<{ message: string }>(`/integrations/${id}`, { method: 'DELETE' });
  }

  public testIntegration(id: number) {
    return this.request<any>(`/integrations/${id}/test`, { method: 'POST' });
  }

  // Audit Logs
  public getAuditLogs(params?: {
    entity?: string;
    action?: string;
    status?: string;
    search?: string;
    page?: number;
    pageSize?: number;
    limit?: number;
  }) {
    const query = new URLSearchParams();
    if (params?.entity) query.append('entity', params.entity);
    if (params?.action) query.append('action', params.action);
    if (params?.status) query.append('status', params.status);
    if (params?.search) query.append('search', params.search);
    if (params?.page) query.append('page', String(params.page));
    if (params?.pageSize) query.append('pageSize', String(params.pageSize));
    if (params?.limit) query.append('limit', String(params.limit));
    return this.request<{
      items: any[];
      total: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>(`/audit-logs?${query.toString()}`);
  }

  // ==========================================
  // TOTVS PROTHEUS NORMALIZATION & TRACEABILITY
  // ==========================================

  public syncProtheusRest(payload: any) {
    return this.request<ProtheusSyncResult>('/protheus/sync/rest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public validateProtheusMock() {
    return this.request<ProtheusMockValidationReport>('/protheus/mock/validate', {
      method: 'GET',
      cache: 'no-store',
    });
  }

  public getProtheusMockData(entity: string, cursor?: string, pageSize = 10) {
    const query = new URLSearchParams({ entity, pageSize: String(pageSize) });
    if (cursor) query.set('cursor', cursor);
    return this.request<ProtheusMockDataPage>(`/protheus/mock/data?${query.toString()}`, {
      method: 'GET',
      cache: 'no-store',
    });
  }

  public getProtheusMockFlowCheck() {
    return this.request<ProtheusMockFlowCheck>('/protheus/mock/flow-check', {
      method: 'GET',
      cache: 'no-store',
    });
  }

  public syncProtheusUpload(content: string, fileName: string, entityType?: string) {
    return this.request<ProtheusSyncResult>('/protheus/sync/upload', {
      method: 'POST',
      body: JSON.stringify({ content, fileName, entityType }),
    });
  }

  public getProtheusSalesOrders(params?: { search?: string; status?: string; limit?: number }) {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.status) query.append('status', params.status);
    if (params?.limit) query.append('limit', String(params.limit));
    return this.request<any[]>(`/protheus/pv?${query.toString()}`);
  }

  public getProtheusSalesOrderDetail(numeroPv: string) {
    return this.request<any>(`/protheus/pv/${encodeURIComponent(numeroPv)}`);
  }

  public getProtheusProductionOrders(params?: {
    search?: string;
    status?: string;
    product?: string;
    pv?: string;
    limit?: number;
  }) {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.status) query.append('status', params.status);
    if (params?.product) query.append('product', params.product);
    if (params?.pv) query.append('pv', params.pv);
    if (params?.limit) query.append('limit', String(params.limit));
    return this.request<any[]>(`/protheus/op?${query.toString()}`);
  }

  public getProtheusProductionOrderDetail(numeroOp: string) {
    return this.request<any>(`/protheus/op/${encodeURIComponent(numeroOp)}`);
  }

  public getProtheusProducts(limit = 100) {
    return this.request<any[]>(`/protheus/products?limit=${limit}`);
  }

  public getProtheusBatches(limit = 50) {
    return this.request<any[]>(`/protheus/batches?limit=${limit}`);
  }

  public getProtheusTableData(entity: string, params?: { search?: string; page?: number; pageSize?: number }) {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    return this.request<{ rows: Record<string, unknown>[]; page: number; pageSize: number; total: number }>(
      `/protheus/table-data/${encodeURIComponent(entity)}?${query.toString()}`,
    );
  }

  // ==========================================
  // MODULE 2: ADVANCED TRACEABILITY ENGINE
  // ==========================================

  public getTraceabilityMatrix(params?: {
    search?: string;
    numeroPv?: string;
    numeroOp?: string;
    cliente?: string;
    codigoProduto?: string;
    statusOp?: string;
    statusPv?: string;
    postoTrabalho?: string;
    dataInicio?: string;
    dataFim?: string;
    situacaoPrazo?: 'NO_PRAZO' | 'ATRASADO' | 'RISCO_ATRASO' | 'CONCLUIDO' | 'SEM_PREVISAO';
    apenasAtrasadas?: boolean;
    apenasComRefugo?: boolean;
    semVinculoPv?: boolean;
    page?: number;
    limit?: number;
  }) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, val]) => {
        if (val !== undefined && val !== null && val !== '') {
          query.append(key, String(val));
        }
      });
    }
    return this.request<{
      items: any[];
      total: number;
      page: number;
      limit: number;
      summary: {
        totalOps: number;
        totalPlanejado: number;
        totalProduzido: number;
        totalRefugo: number;
        percentualProduzido: number | null;
        porSituacao: Record<'NO_PRAZO' | 'ATRASADO' | 'RISCO_ATRASO' | 'CONCLUIDO' | 'SEM_PREVISAO', number>;
        principaisProdutos: Array<{ codigoProduto: string; descricaoProduto: string; quantidadeProduzida: number; totalOps: number }>;
      };
    }>(`/traceability/matrix?${query.toString()}`);
  }

  public getTraceabilityOpDetail(numeroOp: string) {
    return this.request<any>(`/traceability/op/${encodeURIComponent(numeroOp)}`);
  }

  public getTraceabilityMetrics() {
    return this.request<{
      totalOps: number;
      totalPvs: number;
      opsEmAndamento: number;
      opsConcluidas: number;
      opsAtrasadas: number;
      opsComRefugo: number;
      taxaEntregaPrazoPercentual: number;
    }>('/traceability/metrics');
  }

  public getOccurrences(params?: Record<string, string | number | boolean | undefined>) {
    const query = new URLSearchParams();
    Object.entries(params || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.append(key, String(value));
    });
    return this.request<any>(`/occurrences?${query.toString()}`);
  }

  public getOccurrenceStats(params?: { from?: string; to?: string; sector?: string; type?: string }) {
    const query = new URLSearchParams();
    Object.entries(params || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.append(key, String(value));
    });
    const suffix = query.size ? `?${query.toString()}` : '';
    return this.request<OccurrenceAnalyticsStats>(`/stats/occurrences${suffix}`);
  }

  public getCommunicationDirectory() { return this.request<Array<{ id: number; name: string; department: string | null; role?: string; avatarUrl?: string | null }>>('/communications/directory'); }
  public getCommunicationDirectConversations() { return this.request<any[]>('/communications/direct'); }
  public searchCommunicationMessages(query: string, offset = 0) {
    const params = new URLSearchParams({ q: query, offset: String(offset) });
    return this.request<{ items: Array<{ sourceKind: 'group' | 'direct'; messageId: number; conversationId: number; conversationName: string; conversationSubtitle: string | null; authorName: string; body: string; createdAt: string }>; hasMore: boolean; nextOffset: number | null }>(`/communications/search?${params.toString()}`);
  }
  private communicationMessagePage(path: string, params?: { beforeId?: number; afterId?: number; changedAfter?: string; limit?: number }) {
    const query = new URLSearchParams();
    Object.entries(params || {}).forEach(([key, value]) => { if (value !== undefined) query.set(key, String(value)); });
    return this.request<any[]>(`${path}${query.size ? `?${query.toString()}` : ''}`);
  }
  private communicationMessageSearch(path: string, search: string, beforeId?: number) {
    const query = new URLSearchParams({ search, limit: '30' });
    if (beforeId !== undefined) query.set('beforeId', String(beforeId));
    return this.request<{ items: any[]; total: number }>(`${path}?${query.toString()}`);
  }
  public getCommunicationDirectMessages(conversationId: number, params?: { beforeId?: number; afterId?: number; changedAfter?: string; limit?: number }) { return this.communicationMessagePage(`/communications/direct/${conversationId}/messages`, params); }
  public getCommunicationDirectMessageActions(conversationId: number) { return this.request<{ pinnedId: number | null; favoriteIds: number[] }>(`/communications/direct/${conversationId}/message-actions`); }
  public setCommunicationDirectMessageAction(conversationId: number, messageId: number, action: 'pin' | 'favorite', enabled: boolean) { return this.request<{ pinnedId: number | null; favoriteIds: number[] }>(`/communications/direct/${conversationId}/messages/${messageId}/actions`, { method: 'PUT', body: JSON.stringify({ action, enabled }) }); }
  public searchCommunicationDirectMessages(conversationId: number, search: string, beforeId?: number) { return this.communicationMessageSearch(`/communications/direct/${conversationId}/messages`, search, beforeId); }
  public clearCommunicationDirectHistory(conversationId: number) { return this.request<{ success: boolean }>(`/communications/direct/${conversationId}/clear`, { method: 'PATCH' }); }
  public markCommunicationDirectRead(conversationId: number) { return this.request<{ success: boolean }>(`/communications/direct/${conversationId}/read`, { method: 'PATCH' }); }
  public startCommunicationDirectConversation(recipientId: number) { return this.request<{ conversationId: number }>('/communications/direct/start', { method: 'POST', body: JSON.stringify({ recipientId }) }); }
  public startCommunicationDirectMessage(recipientId: number, body: string, clientMessageId?: string, mentionedUserIds?: number[]) { return this.request<{ conversationId: number; message: any }>('/communications/direct/messages', { method: 'POST', body: JSON.stringify({ recipientId, body, clientMessageId, mentionedUserIds }) }); }
  public sendCommunicationDirectMessage(conversationId: number, body: string, replyToMessageId?: number | null, clientMessageId?: string, mentionedUserIds?: number[]) { return this.request<any>(`/communications/direct/${conversationId}/messages`, { method: 'POST', body: JSON.stringify({ body, replyToMessageId, clientMessageId, mentionedUserIds }) }); }
  public deleteCommunicationDirectMessage(conversationId: number, messageId: number) { return this.request<{ success: boolean }>(`/communications/direct/${conversationId}/messages/${messageId}`, { method: 'DELETE' }); }
  public editCommunicationDirectMessage(conversationId: number, messageId: number, body: string) { return this.request<any>(`/communications/direct/${conversationId}/messages/${messageId}`, { method: 'PUT', body: JSON.stringify({ body }) }); }
  public addCommunicationDirectReaction(conversationId: number, messageId: number, emoji: string) { return this.request<{ success: boolean }>(`/communications/direct/${conversationId}/messages/${messageId}/reactions`, { method: 'PUT', body: JSON.stringify({ emoji }) }); }
  public removeCommunicationDirectReaction(conversationId: number, messageId: number, emoji: string) { return this.request<{ success: boolean }>(`/communications/direct/${conversationId}/messages/${messageId}/reactions`, { method: 'DELETE', body: JSON.stringify({ emoji }) }); }
  public sendCommunicationDirectAudio(conversationId: number, audio: Blob, durationMs: number) { return this.uploadCommunicationAudio(`/communications/direct/${conversationId}/audio`, audio, durationMs); }
  public getCommunicationDirectAudio(conversationId: number, messageId: number) { return this.getPrivateAudio(`/communications/direct/${conversationId}/messages/${messageId}/audio`); }
  public sendCommunicationDirectImage(conversationId: number, file: Blob, caption?: string) { return this.uploadPrivateImage(`/communications/direct/${conversationId}/image`, file, caption); }
  public getCommunicationDirectImage(conversationId: number, messageId: number) { return this.getPrivateBlobUrl(`/communications/direct/${conversationId}/messages/${messageId}/image`, 'Não foi possível carregar a imagem.'); }
  public sendCommunicationDirectAttachment(conversationId: number, file: File) { return this.uploadCommunicationAttachment(`/communications/direct/${conversationId}/attachment`, file); }
  public getCommunicationDirectAttachment(conversationId: number, messageId: number) { return this.getPrivateBlobUrl(`/communications/direct/${conversationId}/messages/${messageId}/attachment`, 'Não foi possível baixar o arquivo.'); }
  public saveCommunicationDirectDrawing(conversationId: number, messageId: number, drawingData: DrawingOverlayData) {
    return this.request<any>(`/communications/direct/${conversationId}/messages/${messageId}/drawing`, {
      method: 'PUT',
      body: JSON.stringify({ drawingData }),
    });
  }
  public getCommunicationDirectProfile(conversationId: number) { return this.request<{ id: number; name: string; department: string | null; role: string; status: string; avatarUrl?: string | null }>(`/communications/direct/${conversationId}/profile`); }
  public getCommunicationGroups() { return this.request<any[]>('/communications/groups'); }
  public getCommunicationMessages(groupId: number, params?: { beforeId?: number; afterId?: number; changedAfter?: string; limit?: number }) { return this.communicationMessagePage(`/communications/groups/${groupId}/messages`, params); }
  public getCommunicationGroupMessageActions(groupId: number) { return this.request<{ pinnedId: number | null; favoriteIds: number[] }>(`/communications/groups/${groupId}/message-actions`); }
  public setCommunicationGroupMessageAction(groupId: number, messageId: number, action: 'pin' | 'favorite', enabled: boolean) { return this.request<{ pinnedId: number | null; favoriteIds: number[] }>(`/communications/groups/${groupId}/messages/${messageId}/actions`, { method: 'PUT', body: JSON.stringify({ action, enabled }) }); }
  public searchCommunicationGroupMessages(groupId: number, search: string, beforeId?: number) { return this.communicationMessageSearch(`/communications/groups/${groupId}/messages`, search, beforeId); }
  public clearCommunicationGroupHistory(groupId: number) { return this.request<{ success: boolean }>(`/communications/groups/${groupId}/clear`, { method: 'PATCH' }); }
  public deleteCommunicationGroup(groupId: number) { return this.request<{ success: boolean }>(`/communications/groups/${groupId}`, { method: 'DELETE' }); }
  public getCommunicationGroupMembers(groupId: number) { return this.request<Array<{ id: number; name: string; department: string | null; role: string; avatarUrl?: string | null }>>(`/communications/groups/${groupId}/members`); }
  public markCommunicationGroupRead(groupId: number) { return this.request<{ success: boolean }>(`/communications/groups/${groupId}/read`, { method: 'PATCH' }); }
  public createCommunicationGroup(name: string, sector: string, memberIds: number[]) { return this.request<any>('/communications/groups', { method: 'POST', body: JSON.stringify({ name, sector, memberIds }) }); }
  public sendCommunicationMessage(groupId: number, body: string, replyToMessageId?: number | null, clientMessageId?: string, mentionedUserIds?: number[]) { return this.request<any>(`/communications/groups/${groupId}/messages`, { method: 'POST', body: JSON.stringify({ body, replyToMessageId, clientMessageId, mentionedUserIds }) }); }
  public deleteCommunicationMessage(groupId: number, messageId: number) { return this.request<{ success: boolean }>(`/communications/groups/${groupId}/messages/${messageId}`, { method: 'DELETE' }); }
  public editCommunicationGroupMessage(groupId: number, messageId: number, body: string) { return this.request<any>(`/communications/groups/${groupId}/messages/${messageId}`, { method: 'PUT', body: JSON.stringify({ body }) }); }
  public addCommunicationGroupReaction(groupId: number, messageId: number, emoji: string) { return this.request<{ success: boolean }>(`/communications/groups/${groupId}/messages/${messageId}/reactions`, { method: 'PUT', body: JSON.stringify({ emoji }) }); }
  public removeCommunicationGroupReaction(groupId: number, messageId: number, emoji: string) { return this.request<{ success: boolean }>(`/communications/groups/${groupId}/messages/${messageId}/reactions`, { method: 'DELETE', body: JSON.stringify({ emoji }) }); }
  public sendCommunicationGroupAudio(groupId: number, audio: Blob, durationMs: number) { return this.uploadCommunicationAudio(`/communications/groups/${groupId}/audio`, audio, durationMs); }
  public getCommunicationGroupAudio(groupId: number, messageId: number) { return this.getPrivateAudio(`/communications/groups/${groupId}/messages/${messageId}/audio`); }
  public sendCommunicationGroupImage(groupId: number, file: Blob, caption?: string) { return this.uploadPrivateImage(`/communications/groups/${groupId}/image`, file, caption); }
  public getCommunicationGroupImage(groupId: number, messageId: number) { return this.getPrivateBlobUrl(`/communications/groups/${groupId}/messages/${messageId}/image`, 'Não foi possível carregar a imagem.'); }
  public sendCommunicationGroupAttachment(groupId: number, file: File) { return this.uploadCommunicationAttachment(`/communications/groups/${groupId}/attachment`, file); }
  public getCommunicationGroupAttachment(groupId: number, messageId: number) { return this.getPrivateBlobUrl(`/communications/groups/${groupId}/messages/${messageId}/attachment`, 'Não foi possível baixar o arquivo.'); }
  public getCommunicationEventHistory(scope: { groupId?: number; directId?: number }, afterEventId = 0, limit = 100) {
    const query = new URLSearchParams({ ...(scope.groupId ? { groupId: String(scope.groupId) } : { directId: String(scope.directId) }), afterEventId: String(afterEventId), limit: String(limit) });
    return this.request<Array<{ id: number; eventType: string; messageId: number | null; createdAt: string }>>(`/communications/events/history?${query.toString()}`);
  }
  public async watchCommunicationEvents(
    scope: { groupId?: number; directId?: number },
    onChange: (eventId?: number) => void,
    signal: AbortSignal,
    onReady?: (latestEventId?: number) => void,
  ): Promise<void> {
    const query = scope.groupId ? `groupId=${scope.groupId}` : `directId=${scope.directId}`;
    const response = await fetch(`/api/communications/events?${query}`, { headers: { Authorization: `Bearer ${this.token || ''}`, Accept: 'text/event-stream' }, signal, cache: 'no-store' });
    if (!response.ok || !response.body) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || 'Não foi possível conectar às atualizações da conversa.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let separator = buffer.indexOf('\n\n');
        while (separator >= 0) {
          const block = buffer.slice(0, separator);
          buffer = buffer.slice(separator + 2);
          if (block.split('\n').some(line => line.trim() === 'event: ready')) {
            const dataLine = block.split('\n').find(line => line.startsWith('data:'));
            let payload: { latestEventId?: number } = {};
            try { payload = dataLine ? JSON.parse(dataLine.slice(5).trim() || '{}') : {}; } catch { /* ignore malformed ready data */ }
            onReady?.(Number.isSafeInteger(payload.latestEventId) ? payload.latestEventId : undefined);
          } else if (block.split('\n').some(line => line.trim() === 'event: messages-changed')) {
            const dataLine = block.split('\n').find(line => line.startsWith('data:'));
            let payload: { eventId?: number } = {};
            try { payload = dataLine ? JSON.parse(dataLine.slice(5).trim() || '{}') : {}; } catch { /* polling fallback handles malformed SSE data */ }
            onChange(Number.isSafeInteger(payload.eventId) ? payload.eventId : undefined);
          }
          separator = buffer.indexOf('\n\n');
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  public saveCommunicationGroupDrawing(groupId: number, messageId: number, drawingData: DrawingOverlayData) {
    return this.request<any>(`/communications/groups/${groupId}/messages/${messageId}/drawing`, {
      method: 'PUT',
      body: JSON.stringify({ drawingData }),
    });
  }

  private async uploadCommunicationAudio(path: string, audio: Blob, durationMs: number) {
    if (audio.size > 5 * 1024 * 1024) {
      throw new Error('O áudio excede o limite máximo de 5 MB mesmo após compressão.');
    }
    const response = await fetch(`/api${path}?durationMs=${Math.round(durationMs)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token || ''}`, 'Content-Type': audio.type.split(';')[0] || 'audio/webm' },
      body: audio,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Não foi possível enviar o áudio.') as Error & { status?: number; code?: string };
      error.status = response.status;
      error.code = data.code;
      throw error;
    }
    return data;
  }

  private async uploadPrivateImage(path: string, file: Blob, caption?: string) {
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('A imagem excede o limite máximo de 5 MB mesmo após compressão.');
    }
    const query = caption?.trim() ? `?caption=${encodeURIComponent(caption.trim().slice(0, 500))}` : '';
    const response = await fetch(`/api${path}${query}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token || ''}`,
        'Content-Type': file.type.split(';')[0] || 'image/jpeg',
      },
      body: file,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Não foi possível enviar a imagem.') as Error & { status?: number; code?: string };
      error.status = response.status;
      error.code = data.code;
      throw error;
    }
    return data;
  }

  private async uploadCommunicationAttachment(path: string, file: File) {
    if (file.size > 10 * 1024 * 1024) throw new Error('O arquivo excede o limite máximo de 10 MB.');
    const response = await fetch(`/api${path}?filename=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token || ''}`, 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Não foi possível enviar o arquivo.') as Error & { status?: number; code?: string };
      error.status = response.status;
      error.code = data.code;
      throw error;
    }
    return data;
  }

  private async getPrivateAudio(path: string): Promise<string> {
    return this.getPrivateBlobUrl(path, 'Não foi possível carregar o áudio.');
  }

  private storePrivateBlobCache(cacheKey: string, blob: Blob) {
    if (blob.size <= 0 || blob.size > 5 * 1024 * 1024) return;
    const existing = this.privateBlobCache.get(cacheKey);
    if (existing) {
      this.privateBlobCacheBytes -= existing.size;
      this.privateBlobCache.delete(cacheKey);
    }
    this.privateBlobCache.set(cacheKey, { blob, size: blob.size });
    this.privateBlobCacheBytes += blob.size;
    while (
      this.privateBlobCache.size > ApiService.MAX_PRIVATE_BLOB_CACHE_ITEMS
      || this.privateBlobCacheBytes > ApiService.MAX_PRIVATE_BLOB_CACHE_BYTES
    ) {
      const oldestKey = this.privateBlobCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.privateBlobCache.get(oldestKey);
      this.privateBlobCache.delete(oldestKey);
      if (oldest) this.privateBlobCacheBytes -= oldest.size;
    }
  }

  private async getPrivateBlobUrl(path: string, fallbackMessage: string): Promise<string> {
    const tokenScope = this.token ? this.token.slice(-16) : 'anon';
    const cacheKey = `${tokenScope}:${path}`;
    const cached = this.privateBlobCache.get(cacheKey);
    if (cached) {
      // Refresh LRU recency
      this.privateBlobCache.delete(cacheKey);
      this.privateBlobCache.set(cacheKey, cached);
      return URL.createObjectURL(cached.blob);
    }

    let pending = this.inFlightBlobRequests.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const response = await fetch(`/api${path}`, {
          headers: { Authorization: `Bearer ${this.token || ''}` },
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          const error = new Error(data.error || fallbackMessage) as Error & { status?: number; code?: string };
          error.status = response.status;
          error.code = data.code;
          throw error;
        }
        const blob = await response.blob();
        this.storePrivateBlobCache(cacheKey, blob);
        return blob;
      })().finally(() => {
        this.inFlightBlobRequests.delete(cacheKey);
      });
      this.inFlightBlobRequests.set(cacheKey, pending);
    }

    const blob = await pending;
    return URL.createObjectURL(blob);
  }

  public getOccurrencesForOp(numeroOp: string) {
    return this.request<any[]>(`/occurrences/op/${encodeURIComponent(numeroOp)}`);
  }

  public getOccurrence(id: number) {
    return this.request<any>(`/occurrences/${id}`);
  }

  public searchOccurrenceOrders(search: string) {
    const query = new URLSearchParams({ search });
    return this.request<any[]>(`/occurrences/orders?${query.toString()}`);
  }

  public createOccurrence(payload: {
    numeroOp?: string; opNumber?: string; pvNumber?: string; parentProduct?: string; componentCode?: string;
    warehouse?: string; currentBalance?: number | string; type?: string; sector?: string; priority?: string;
    assigneeId?: number; slaMinutes?: number;
    occurrenceType?: string; description: string;
    operation?: string; workstation?: string; immediateAction?: string;
  }) {
    return this.request<any>('/occurrences', { method: 'POST', body: JSON.stringify(payload) });
  }

  public createOccurrenceFromMessage(payload: {
    messageKind?: 'group' | 'direct'; messageId?: number; body?: string;
    type?: string; opNumber?: string; numeroOp?: string; pvNumber?: string; parentProduct?: string;
    componentCode?: string; warehouse?: string; currentBalance?: number | string;
    sector?: string; priority?: string; assigneeId?: number;
    occurrenceType?: string; description?: string;
  }) {
    return this.request<any>('/occurrences/from-message', { method: 'POST', body: JSON.stringify(payload) });
  }

  public getOccurrenceAssignees() {
    return this.request<Array<{ id: number; uid: string; name: string; role: string; department: string | null; avatarUrl: string | null }>>('/occurrences/assignees');
  }

  public assignOccurrence(id: number, assigneeId: number | 'me', message?: string) {
    return this.request<any>(`/occurrences/${id}/assign`, { method: 'PATCH', body: JSON.stringify({ assigneeId, message }) });
  }

  public getOccurrenceMessages(id: number) {
    return this.request<{ messages: any[]; attachments: any[] }>(`/occurrences/${id}/messages`);
  }

  public addOccurrenceMessage(id: number, body: string) {
    return this.request<{ message: any; occurrence: any }>(`/occurrences/${id}/messages`, { method: 'POST', body: JSON.stringify({ body }) });
  }

  public completeOccurrence(id: number, resolutionText: string) {
    return this.request<any>(`/occurrences/${id}/complete`, { method: 'PATCH', body: JSON.stringify({ resolutionText }) });
  }

  public addOccurrenceEvent(id: number, message: string) {
    return this.request<any>(`/occurrences/${id}/events`, { method: 'POST', body: JSON.stringify({ message }) });
  }

  public changeOccurrenceStatus(id: number, status: string, message: string, resolutionText?: string) {
    return this.request<any>(`/occurrences/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, message, resolutionText }) });
  }

  public uploadOccurrenceImage(occurrenceId: number, file: Blob, caption?: string) {
    return this.uploadPrivateImage(`/occurrences/${occurrenceId}/image`, file, caption);
  }

  public uploadOccurrenceAudio(occurrenceId: number, audio: Blob, durationMs: number) {
    return this.uploadCommunicationAudio(`/occurrences/${occurrenceId}/audio`, audio, durationMs);
  }

  public getOccurrenceAttachmentFile(occurrenceId: number, attachmentId: number) {
    return this.getPrivateBlobUrl(`/occurrences/${occurrenceId}/attachments/${attachmentId}/file`, 'Não foi possível carregar o anexo.');
  }

  public saveOccurrenceAttachmentDrawing(occurrenceId: number, attachmentId: number, drawingData: DrawingOverlayData) {
    return this.request<any>(`/occurrences/${occurrenceId}/attachments/${attachmentId}/drawing`, {
      method: 'PUT',
      body: JSON.stringify({ drawingData }),
    });
  }

  public async downloadOccurrencesCsv(params?: Record<string, any>) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, val]) => {
        if (val !== undefined && val !== null && val !== '') {
          query.append(key, String(val));
        }
      });
    }
    const headers: Record<string, string> = {};
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    const res = await fetch(`/api/occurrences/export/csv?${query.toString()}`, { headers });
    if (!res.ok) throw new Error('Falha ao exportar CSV de ocorrências.');
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus_ocorrencias_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }

  public previewOccurrencesImport(content: string) {
    return this.request<OccurrenceImportPreviewResult>('/occurrences/import/preview', {
      method: 'POST',
      body: JSON.stringify({ content }),
    });
  }

  public confirmOccurrencesImport(content: string, skipDuplicates = true) {
    return this.request<OccurrenceImportConfirmResult>('/occurrences/import/confirm', {
      method: 'POST',
      body: JSON.stringify({ content, skipDuplicates }),
    });
  }

  // Notifications & Web Push
  public getNotifications() {
    return this.request<NotificationInboxResponse>('/notifications');
  }

  public markNotificationRead(id: number) {
    return this.request<AppNotification>(`/notifications/${id}/read`, { method: 'PATCH' });
  }

  public markAllNotificationsRead() {
    return this.request<{ markedCount: number }>('/notifications/read-all', { method: 'PATCH' });
  }

  public getNotificationPreferences() {
    return this.request<NotificationPreferencesResponse>('/notifications/preferences');
  }

  public updateNotificationPreferences(payload: {
    scope?: NotificationScope;
    quietHoursEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
  }) {
    return this.request<NotificationPreferencesResponse>('/notifications/preferences', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  public getVapidPublicKey() {
    return this.request<{ enabled: boolean; publicKey: string | null }>('/notifications/push/vapid-public-key');
  }

  public subscribePush(payload: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    deviceLabel?: string;
  }) {
    return this.request<{ id: number; userId: number; deviceLabel: string | null; isActive: boolean }>('/notifications/subscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public unsubscribePush(endpoint?: string | null) {
    return this.request<{ removed: number }>('/notifications/subscribe', {
      method: 'DELETE',
      body: JSON.stringify(endpoint ? { endpoint } : {}),
    });
  }

  public getShiftSummary() {
    return this.request<ShiftBacklogSummary>('/notifications/shift-summary');
  }

  public async downloadTraceabilityCsv(params?: Record<string, any>) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, val]) => {
        if (val !== undefined && val !== null && val !== '') {
          query.append(key, String(val));
        }
      });
    }

    const headers: Record<string, string> = {};
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const res = await fetch(`/api/traceability/export/csv?${query.toString()}`, { headers });
    if (!res.ok) throw new Error('Falha ao exportar CSV de rastreabilidade');
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus_rastreabilidade_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }

  public async downloadTraceabilityJson(params?: Record<string, any>) {
    const query = new URLSearchParams();
    if (params) {
      Object.entries(params).forEach(([key, val]) => {
        if (val !== undefined && val !== null && val !== '') {
          query.append(key, String(val));
        }
      });
    }

    const headers: Record<string, string> = {};
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const res = await fetch(`/api/traceability/export/json?${query.toString()}`, { headers });
    if (!res.ok) throw new Error('Falha ao exportar JSON de rastreabilidade');
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus_rastreabilidade_${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }

  // Assistente Flash (Copilot & PCP Intelligence)
  public async sendCopilotMessage(
    message: string,
    history?: Array<{ role: 'user' | 'model'; text: string }>,
    language: 'pt-BR' | 'en-US' | 'es-ES' = 'pt-BR',
    personality: 'direct' | 'casual' | 'formal' = 'casual',
  ): Promise<{ reply: string; mode: 'gemini' | 'data_fallback'; actions?: Array<{ type: string; target: string; label: string }> }> {
    return this.request('/copilot/chat', {
      method: 'POST',
      body: JSON.stringify({ message, history, language, personality }),
    });
  }

  public async sendCopilotVision(
    images: File[],
    message = '',
    history: Array<{ role: 'user' | 'model'; text: string }> = [],
    language: 'pt-BR' | 'en-US' | 'es-ES' = 'pt-BR',
    personality: 'direct' | 'casual' | 'formal' = 'casual',
  ): Promise<{ reply: string; mode: 'gemini' | 'data_fallback'; actions?: Array<{ type: string; target: string; label: string }> }> {
    const limitedImages = images.slice(0, 4);
    const maxUncompressedBytes = limitedImages.length > 1 ? 220_000 : 320_000;
    const fileToPayload = async (file: File): Promise<{ mimeType: string; dataBase64: string }> => {
      const readBlobAsBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const commaIndex = result.indexOf(',');
          resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
        };
        reader.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
        reader.readAsDataURL(blob);
      });

      const supported = file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp';
      if (supported && file.size <= maxUncompressedBytes) {
        return { mimeType: file.type, dataBase64: await readBlobAsBase64(file) };
      }

      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Não foi possível processar a imagem selecionada.'));
          el.src = objectUrl;
        });
        const natW = img.naturalWidth || 1280;
        const natH = img.naturalHeight || 720;
        const scale = Math.min(1, 1280 / Math.max(natW, natH));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(natW * scale));
        canvas.height = Math.max(1, Math.round(natH * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Falha ao preparar imagem para leitura.');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const targetMime = file.type === 'image/png' && canvas.width * canvas.height <= maxUncompressedBytes ? 'image/png' : 'image/jpeg';
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, targetMime, targetMime === 'image/jpeg' ? 0.84 : undefined),
        );
        if (!blob) throw new Error('Falha ao preparar imagem para leitura.');
        return {
          mimeType: blob.type || targetMime,
          dataBase64: await readBlobAsBase64(blob),
        };
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };

    const prepared = await Promise.all(limitedImages.map(fileToPayload));

    return this.request('/copilot/vision', {
      method: 'POST',
      body: JSON.stringify({
        message: message.trim().slice(0, 2000),
        images: prepared,
        history: history.slice(-6),
        language,
        personality,
      }),
    });
  }

  public async sendCopilotAudio(audio: Blob, history: Array<{ role: 'user' | 'model'; text: string }> = [], language: 'pt-BR' | 'en-US' | 'es-ES' = 'pt-BR', personality: 'direct' | 'casual' | 'formal' = 'casual') {
    const response = await fetch('/api/copilot/audio', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token || ''}`,
        'Content-Type': audio.type.split(';')[0] || 'audio/webm',
        'X-Copilot-History': JSON.stringify(history.slice(-6)),
        'X-Copilot-Language': language,
        'X-Copilot-Personality': personality,
      },
      body: audio,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Não foi possível analisar o áudio.');
    return data as { reply: string; mode: 'gemini' | 'data_fallback'; actions?: Array<{ type: string; target: string; label: string }> };
  }

  public async getCopilotBriefing(): Promise<{ reply: string; mode: 'gemini' | 'data_fallback'; actions?: Array<{ type: string; target: string; label: string }> }> {
    return this.request('/copilot/briefing');
  }

  public getCopilotConversations() {
    return this.request<{ conversations: PersistedCopilotConversation[] }>('/copilot/conversations');
  }

  public createCopilotConversation(payload: {
    id?: string;
    title?: string;
    updatedAt?: string;
    messages?: PersistedCopilotMessageInput[];
  }) {
    return this.request<{ conversation: PersistedCopilotConversation }>('/copilot/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  public renameCopilotConversation(conversationId: string, title: string) {
    return this.request<{ conversation: { id: string; title: string; updatedAt: string } }>(`/copilot/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  public deleteCopilotConversation(conversationId: string) {
    return this.request<{ success: boolean }>(`/copilot/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'DELETE',
    });
  }

  public clearCopilotConversation(conversationId: string, welcomeMessage?: PersistedCopilotMessageInput) {
    return this.request<{ conversation: PersistedCopilotConversation }>(`/copilot/conversations/${encodeURIComponent(conversationId)}/clear`, {
      method: 'POST',
      body: JSON.stringify(welcomeMessage ? { welcomeMessage } : {}),
    });
  }

  public appendCopilotMessages(
    conversationId: string,
    messages: PersistedCopilotMessageInput[],
    titleHint?: string,
  ) {
    return this.request<{ conversation: PersistedCopilotConversation }>(`/copilot/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messages, ...(titleHint ? { titleHint } : {}) }),
    });
  }

  public async createFeedback(input: { category: FeedbackCategory; title: string; description: string; sourceScreen?: string }) {
    return this.request<FeedbackSubmission>('/feedback', { method: 'POST', body: JSON.stringify(input) });
  }

  public async getFeedback() {
    return this.request<{ items: FeedbackSubmission[] }>('/feedback');
  }

  public async updateFeedbackStatus(id: number, status: FeedbackStatus) {
    return this.request<FeedbackSubmission>(`/feedback/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
  }

  // Controle de Colaboradores (Planejado - Supervisores e Administradores)
  public async getEmployees() {
    return this.request<{ employees: Employee[]; metrics: EmployeeMetrics }>('/employees');
  }

  public async getEligibleUsersForEmployee() {
    return this.request<Array<{ id: number; uid: string; loginName: string; name: string; role: string; employeeId: number | null }>>('/employees/eligible-users');
  }

  public async createEmployee(input: { name: string; employeeCode?: string | null; department?: string | null; status?: string; linkedUserId?: number | null }) {
    return this.request<Employee>('/employees', { method: 'POST', body: JSON.stringify(input) });
  }

  public async updateEmployee(id: number, input: { name?: string; employeeCode?: string | null; department?: string | null; status?: string; linkedUserId?: number | null }) {
    return this.request<Employee>(`/employees/${id}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  public async deleteEmployee(id: number) {
    return this.request<{ success: boolean }>(`/employees/${id}`, { method: 'DELETE' });
  }

  // Smart Media Storage & 1GB Cloud SQL Protection
  public getStorageStatus() {
    return this.request<StorageStatusSummary>('/storage/status');
  }

  public getAdminStorageMetrics() {
    return this.request<AdminStorageMetrics>('/admin/storage');
  }

  public runAdminRetentionSweep() {
    return this.request<RetentionSweepSummary>('/admin/storage/retention/run', { method: 'POST' });
  }

  public migrateLegacyStorageBlobs() {
    return this.request<{
      totalFound: number;
      migratedCount: number;
      deletedFromPgCount: number;
      storageMode: 'gcs' | 'local';
      targetBucket: string;
    }>('/admin/storage/migrate-legacy', { method: 'POST' });
  }
}

export interface Employee {
  id: number;
  organizationId: number | null;
  employeeCode: string | null;
  name: string;
  department: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt: string;
  updatedAt: string;
  linkedUserId?: number | null;
  linkedUserUid?: string | null;
  linkedUserLogin?: string | null;
  linkedUserRole?: string | null;
  linkedUserAvatar?: string | null;
}

export type DrawingTool = 'pen' | 'highlighter' | 'arrow' | 'rect' | 'circle' | 'text';

export interface DrawingPoint {
  x: number;
  y: number;
}

export interface DrawingStroke {
  id: string;
  tool: DrawingTool;
  color: string;
  width: number;
  points?: DrawingPoint[];
  start?: DrawingPoint;
  end?: DrawingPoint;
  text?: string;
}

export interface DrawingOverlayData {
  version: 1;
  strokes: DrawingStroke[];
  updatedAt?: string;
}

export type NotificationScope = 'MINE' | 'SECTOR' | 'ALL';

export interface AppNotification {
  id: number;
  userId: number;
  occurrenceId: number | null;
  communicationKind?: 'group' | 'direct' | null;
  communicationId?: number | null;
  type: string;
  title: string;
  bodyPreview: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface ShiftBacklogSummary {
  totalOpen: number;
  slaBreached: number;
  bySector: Array<{ sector: string; open: number; breached: number }>;
}

export interface NotificationInboxResponse {
  items: AppNotification[];
  unreadCount: number;
  shiftSummary: ShiftBacklogSummary;
}

export interface NotificationPreferencesResponse {
  scope: NotificationScope;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  activeSubscriptionsCount: number;
}

export interface EmployeeMetrics {
  total: number;
  active: number;
  inactive: number;
  linkedAccounts: number;
  unlinkedOperators: number;
  departmentsCount: number;
  departments: string[];
}

export interface StorageStatusSummary {
  usedBytes: number;
  usedMb: number;
  totalMb: number;
  freeMb: number;
  usedPercent: number;
  dailyGrowthMb: number;
  estimatedDaysRemaining: number | null;
  warningThresholdReached: boolean;
  degradedMode: boolean;
  checkedAt: string;
  storageMode: 'gcs' | 'local';
  hotBucket: string;
  coldBucket: string;
}

export interface AdminStorageMetrics extends StorageStatusSummary {
  retentionSummary: {
    hotAttachments: number;
    coldAttachments: number;
    deletedAttachments: number;
    transcribedAudioCount: number;
    legacyPostgresBlobCount: number;
  };
  recentSnapshots: Array<{
    snapshotDate: string;
    usedMb: number;
  }>;
  recentRetentionLogs: Array<{
    id: number;
    attachmentId: number | null;
    sourceTable: string;
    sourceRecordId: number | null;
    status: string;
    movedAt: string;
    reason: string;
    bucketName: string | null;
  }>;
  thresholds: {
    warningPercent: number;
    degradedPercent: number;
  };
  policySummary: {
    occurrencesText: string;
    imagesAndDrawings: string;
    audioRecordings: string;
    freeChatText: string;
    casualMedia: string;
  };
}

export interface RetentionSweepSummary {
  executedAt: string;
  movedToColdCount: number;
  deletedImagesCount: number;
  deletedAudioCount: number;
  deletedFreeChatCount: number;
  deletedCopilotChatsCount?: number;
  errorsCount: number;
}

export interface PersistedCopilotMessageInput {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  createdAt?: string;
  mode?: 'gemini' | 'data_fallback';
  actions?: Array<{ type: string; target: string; label: string }>;
  forwardedFrom?: { authorName: string; body?: string; hasAudio?: boolean };
  imageCount?: number;
  error?: boolean;
}

export interface PersistedCopilotConversation {
  id: string;
  title: string;
  updatedAt: string;
  messages: Array<PersistedCopilotMessageInput & { createdAt: string }>;
}

export const api = new ApiService();


