// Scope: tags, user id, current screen and fingerprint applied to captured items.

export class Scope {
  tags: Record<string, string> = {};
  user: { id: string } | null = null;
  screen: string | undefined = undefined;
  fingerprint: string[] | undefined = undefined;

  setTag(key: string, value: string): this {
    try { this.tags[String(key)] = String(value); } catch { /* never throw */ }
    return this;
  }

  /** Only the id is kept: never put names, phone numbers or emails here. */
  setUser(user: { id: string | number } | null | undefined): this {
    try {
      this.user = user && user.id !== undefined && user.id !== null && String(user.id) !== '' ? { id: String(user.id) } : null;
    } catch { this.user = null; }
    return this;
  }

  setScreen(name: string | undefined | null): this {
    this.screen = name ? String(name) : undefined;
    return this;
  }

  setFingerprint(parts: string[] | undefined): this {
    this.fingerprint = Array.isArray(parts) && parts.length > 0 ? parts.map(String) : undefined;
    return this;
  }

  clone(): Scope {
    const s = new Scope();
    s.tags = { ...this.tags };
    s.user = this.user ? { ...this.user } : null;
    s.screen = this.screen;
    s.fingerprint = this.fingerprint ? [...this.fingerprint] : undefined;
    return s;
  }
}
