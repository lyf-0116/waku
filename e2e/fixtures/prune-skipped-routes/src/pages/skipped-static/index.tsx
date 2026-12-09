export default function SkippedStatic() {
  return <h1>Skipped Static</h1>;
}

export const getConfig = async () => ({
  render: 'static' as const,
});
