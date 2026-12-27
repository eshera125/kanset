export interface NotificationEmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface Mailer {
  readonly enabled: boolean;
  send(message: NotificationEmailMessage): Promise<void>;
}

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string | null;
  readonly pass: string | null;
  readonly from: string;
}

const DEFAULT_SMTP_PORT = 587;

const parseSmtpPort = (raw: string | undefined): number => {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_SMTP_PORT;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error("Invalid SMTP_PORT");
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 1 || value > 65535) {
    throw new Error("Invalid SMTP_PORT");
  }
  return value;
};

const parseSmtpSecure = (raw: string | undefined): boolean => {
  if (raw === undefined || raw.trim().length === 0) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  throw new Error("Invalid SMTP_SECURE");
};

export const loadSmtpConfig = (env: NodeJS.ProcessEnv = process.env): SmtpConfig | null => {
  const host = env.SMTP_HOST?.trim() ?? "";
  const from = env.SMTP_FROM?.trim() ?? "";
  if (host.length === 0 || from.length === 0) {
    return null;
  }
  if (/[\r\n]/.test(host) || /[\r\n]/.test(from)) {
    throw new Error("Invalid SMTP configuration: header injection");
  }
  const rawUser = env.SMTP_USER?.trim() ?? "";
  const rawPass = env.SMTP_PASS ?? "";
  const user = rawUser.length > 0 ? rawUser : null;
  const pass = rawPass.length > 0 ? rawPass : null;
  if ((user === null) !== (pass === null)) {
    throw new Error("Invalid SMTP credentials: SMTP_USER and SMTP_PASS must be set together");
  }
  return {
    host,
    port: parseSmtpPort(env.SMTP_PORT),
    secure: parseSmtpSecure(env.SMTP_SECURE),
    user,
    pass,
    from,
  };
};

export const sanitizeSubject = (subject: string): string =>
  subject
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 300);

export const sanitizeMailError = (
  error: unknown,
  secrets: readonly (string | null | undefined)[] = [],
): string => {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      message = message.split(secret).join("***");
    }
  }
  message = message.replace(/(pass(?:word)?|token|secret)\s*[=:]\s*\S+/gi, "$1=***");
  message = message.replace(/[\r\n]+/g, " ").trim();
  return message.slice(0, 500);
};

interface NodemailerTransport {
  sendMail(message: {
    readonly from: string;
    readonly to: string;
    readonly subject: string;
    readonly text: string;
  }): Promise<unknown>;
}

interface NodemailerModule {
  createTransport(options: Record<string, unknown>): NodemailerTransport;
}

const loadNodemailer = async (): Promise<NodemailerModule> => {
  const specifier = "nodemailer";
  const loaded = (await import(specifier)) as {
    default?: Partial<NodemailerModule>;
  } & Partial<NodemailerModule>;
  const candidate =
    loaded.default && typeof loaded.default.createTransport === "function"
      ? loaded.default
      : loaded;
  if (typeof candidate.createTransport !== "function") {
    throw new Error("nodemailer_unavailable");
  }
  return candidate as NodemailerModule;
};

export class SmtpMailer implements Mailer {
  readonly enabled = true;
  private readonly config: SmtpConfig;
  private transportPromise: Promise<NodemailerTransport> | null = null;

  constructor(config: SmtpConfig) {
    this.config = config;
  }

  private loadTransport(): Promise<NodemailerTransport> {
    if (!this.transportPromise) {
      this.transportPromise = loadNodemailer().then((nodemailer) =>
        nodemailer.createTransport({
          host: this.config.host,
          port: this.config.port,
          secure: this.config.secure,
          ...(this.config.user !== null && this.config.pass !== null
            ? { auth: { user: this.config.user, pass: this.config.pass } }
            : {}),
        }),
      );
      this.transportPromise.catch(() => {
        this.transportPromise = null;
      });
    }
    return this.transportPromise;
  }

  async send(message: NotificationEmailMessage): Promise<void> {
    const to = message.to.trim();
    if (to.length === 0 || /[\r\n]/.test(to)) {
      throw new Error("invalid_recipient");
    }
    try {
      const transport = await this.loadTransport();
      await transport.sendMail({
        from: this.config.from,
        to,
        subject: sanitizeSubject(message.subject),
        text: message.text,
      });
    } catch (error) {
      throw new Error(sanitizeMailError(error, [this.config.pass, this.config.user]));
    }
  }
}

export class DisabledMailer implements Mailer {
  readonly enabled = false;

  async send(): Promise<void> {
    throw new Error("smtp_not_configured");
  }
}

export const createMailerFromEnv = (env: NodeJS.ProcessEnv = process.env): Mailer => {
  const config = loadSmtpConfig(env);
  return config ? new SmtpMailer(config) : new DisabledMailer();
};
