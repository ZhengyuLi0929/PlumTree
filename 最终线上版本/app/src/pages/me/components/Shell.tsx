// /me 各 tab 共享的基础组件与类型（从原 Me.tsx 拆出，逻辑零改动）

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen py-10 px-5" style={{ background: "#F3ECD2" }}>
      <div className="max-w-2xl mx-auto">{children}</div>
    </div>
  );
}
