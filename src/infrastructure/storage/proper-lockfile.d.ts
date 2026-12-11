declare module 'proper-lockfile' {
  export function lock(path: string, options: { onCompromised: (error: Error) => void }): Promise<() => Promise<void>>;
}
