import { Request, Response } from "@elements/app";
import { authorize, ledgerOptions } from "../../configure";
import { accountBalances } from "../../services";
import html from "./template";

export default function route(req: Request, res: Response) {
  authorize();

  return new html({
    balances: accountBalances(),
    path: ledgerOptions().path,
  });
}
