import { roleName } from "./types";

/** The apps someone has, each with a green dot. The role is only spelled out when it's more than the plain one. */
export default function AppDots({ list }: { list: { app: string; name: string; role: string }[] }) {
  if (!list.length) return <p className="form-hint">No apps yet</p>;
  return (
    <ul className="app-dots">
      {list.map(a => <li key={a.app}><span className="dot dot-on" aria-hidden="true" />{a.name}{a.role !== "user" && <small>{roleName(a.app, a.role)}</small>}</li>)}
    </ul>
  );
}
