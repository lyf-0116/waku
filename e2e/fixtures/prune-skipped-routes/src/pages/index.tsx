export default function Home() {
  return <h1>Home</h1>;
}

export const getConfig = async () => ({
  render: 'static' as const,
});
