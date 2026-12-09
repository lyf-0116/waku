export default function SkippedDynamic() {
  return <h1>Skipped Dynamic</h1>;
}

export const getConfig = async () => ({
  render: 'dynamic' as const,
});
