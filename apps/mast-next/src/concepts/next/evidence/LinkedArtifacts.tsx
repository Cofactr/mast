import { useEffect, useState } from "react";
import { transport, useBridge } from "../../../api/bridge";
import { engineApi } from "../../../api/engine";
import type { ArtifactContent } from "../../../api/contract";
import { Markdown } from "../../../acting/Markdown";
import { ArtifactView } from "../../../acting/Artifacts";

function Artifact({ id, label }: { id: string; label: string }) {
  const [content, setContent] = useState<ArtifactContent | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setContent(null);
    setError(false);
    engineApi.getArtifactContent(id).then(
      (value) => {
        if (active) setContent(value);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [id]);
  return (
    <section className="mn-evs" data-testid="linked-artifact">
      <h4>{label}</h4>
      {error ? (
        <p>Artifact content is unavailable.</p>
      ) : !content ? (
        <p>Loading artifact…</p>
      ) : content.kind === "markdown" ? (
        <Markdown text={content.content} />
      ) : content.encoding === "base64" ? (
        <p>Open this artifact in Mast.</p>
      ) : (
        <pre>{content.content}</pre>
      )}
    </section>
  );
}

export function LinkedArtifacts({ decisionId }: { decisionId: string }) {
  const { snapshot } = useBridge();
  const decision = snapshot.decisions.find((d) => d.id === decisionId);
  const links = decision?.links ?? [];
  const spaceId = snapshot.items.find((i) => i.id === decision?.itemId)?.spaceId;
  const rich = transport.api?.artifacts;
  // with artifact functions, sheets, plans and option pages are read and answered in place; otherwise the content is shown as before
  if (!rich && transport.api !== engineApi) return null;
  return (
    <>
      {links.flatMap((link, index) =>
        link.target.type !== "artifact"
          ? []
          : rich
            ? [<ArtifactView key={`${link.target.id}:${index}`} id={link.target.id} label={link.label} api={rich} spaceId={spaceId} />]
            : [<Artifact key={`${link.target.id}:${index}`} id={link.target.id} label={link.label} />],
      )}
    </>
  );
}
