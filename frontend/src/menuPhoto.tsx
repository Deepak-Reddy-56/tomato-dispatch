import { useRef } from "react";
import { type Item } from "./api";
import { useAuth } from "./auth";
import { useAction, ErrorText } from "./components";
import { NavIcon } from "./navigation";

export function MenuPhoto({ item, className = "" }: { item: Item; className?: string }) {
  return <div className={"menu-photo " + className}>
    {item.photo_url ? <img src={item.photo_url} alt={item.name} loading="lazy" decoding="async"/> :
      <div className="photo-empty"><NavIcon name="menu"/><small>No photo yet</small></div>}
  </div>;
}
export function MenuPhotoEditor({ item }: { item: Item }) {
  const { api } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const path = "/api/portal/menu/" + item.id + "/photo";
  const update = useAction(async (file: File | null) => {
    if (!file) return api(path, { method: "DELETE" });
    if (file.size > 2 * 1024 * 1024) throw new Error("Image must be under 2 MiB.");
    if (!["image/jpeg","image/png","image/webp"].includes(file.type)) throw new Error("Choose a JPEG, PNG or WebP.");
    return api(path, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
  }, [["menu"], ["deals"]]);
  return <div className="photo-editor">
    <MenuPhoto item={item}/>
    <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp" aria-label={"Upload photo for " + item.name}
      onChange={event => { const file = event.target.files?.[0]; if (file) update.mutate(file); event.target.value = ""; }}/>
    <div className="buttons">
      <button type="button" className="secondary" disabled={update.isPending} onClick={() => input.current?.click()}>
        {update.isPending ? "Saving…" : item.photo_url ? "Replace photo" : "Add photo"}
      </button>
      {item.photo_url && <button type="button" className="link" disabled={update.isPending} onClick={() => update.mutate(null)}>Remove photo</button>}
    </div>
    <ErrorText error={update.error}/>
  </div>;
}
