/*
This file is part of Digital Archon's unofficial fork of Notesnook

Copyright (C) 2026 Digital Archon

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import { Flex, Text } from "@theme-ui/components";
import { useEffect, useRef, useState } from "react";
import { BaseDialogProps, DialogManager } from "../../common/dialog-manager";
import { desktop } from "../../common/desktop-bridge";
import Dialog from "../../components/dialog";
import { ErrorText } from "../../components/error-text";
import Field from "../../components/field";
import { Loading } from "../../components/icons";
import { showToast } from "../../utils/toast";
import { usePeers } from "./peers";

const inFours = (code: string) => code.replace(/(....)(?=.)/g, "$1 ");

/** Shows a code for the other computer, until it is used or taken back. */
export const ShowCodeDialog = DialogManager.register(function ShowCodeDialog({
  onClose
}: BaseDialogProps<boolean>) {
  const { pairing, pairingError, lastPaired, tor } = usePeers();
  const [openedAt] = useState(Date.now);
  useEffect(() => {
    void desktop?.da.tor.showCode.mutate();
  }, []);
  useEffect(() => {
    if (!lastPaired || lastPaired.at < openedAt) return;
    showToast("success", `${lastPaired.name} was added.`);
    onClose(true);
  }, [lastPaired, openedAt, onClose]);

  const cancel = () => {
    void desktop?.da.tor.cancelCode.mutate();
    onClose(false);
  };
  return (
    <Dialog
      testId="tor-code-dialog"
      isOpen={true}
      width={460}
      title="Add a computer"
      description="On the other computer, open DA Config, choose Tor there too, and press Enter a code. Both have to be on, and signed in to the same account."
      onClose={cancel}
      negativeButton={{ text: "Cancel", onClick: cancel }}
    >
      <Flex sx={{ flexDirection: "column", alignItems: "center", gap: 2 }}>
        {pairingError ? (
          <ErrorText error={pairingError} />
        ) : (
          <>
            <Text
              data-test-id="tor-code"
              sx={{
                fontFamily: "monospace",
                fontSize: 26,
                userSelect: "text",
                color: pairing?.isReady ? "paragraph" : "paragraph-secondary"
              }}
            >
              {pairing ? inFours(pairing.code) : "…"}
            </Text>
            <Flex sx={{ alignItems: "center", gap: 1 }}>
              <Loading size={14} />
              <Text variant="subBody">
                {pairing?.isReady
                  ? "Ready. Waiting for the other computer."
                  : tor.step === "ready"
                  ? "Getting ready: about a minute."
                  : `Connecting to Tor: ${tor.progress}%`}
              </Text>
            </Flex>
          </>
        )}
        <Text variant="subBody">
          The code works once. Whoever has it can add a computer to yours, so
          give it to nobody.
        </Text>
      </Flex>
    </Dialog>
  );
});

export const EnterCodeDialog = DialogManager.register(function EnterCodeDialog({
  onClose
}: BaseDialogProps<boolean>) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const isShown = useRef(true);
  useEffect(() => {
    isShown.current = true;
    return () => void (isShown.current = false);
  }, []);

  const cancel = () => {
    isShown.current = false;
    if (isBusy) void desktop?.da.tor.cancelUse.mutate();
    onClose(false);
  };
  return (
    <Dialog
      testId="tor-enter-code-dialog"
      isOpen={true}
      width={460}
      title="Enter a code"
      description="The one your other computer shows. Wait until it says it is ready."
      onClose={cancel}
      negativeButton={{ text: "Cancel", onClick: cancel }}
      positiveButton={{
        text: "Add",
        loading: isBusy,
        disabled: isBusy || !code.trim(),
        onClick: async () => {
          setIsBusy(true);
          setError("");
          try {
            const name = await desktop?.da.tor.useCode.mutate({ code });
            if (!isShown.current) return;
            showToast("success", `${name} was added.`);
            if (isShown.current) onClose(true);
          } catch (e) {
            if (isShown.current) setError((e as Error).message);
          } finally {
            if (isShown.current) setIsBusy(false);
          }
        }
      }}
    >
      <Field
        id="tor-code-input"
        label="Code"
        autoFocus
        placeholder="0000 0000 0000 0000"
        value={code}
        maxLength={30}
        onChange={(e) => setCode(e.target.value)}
      />
      {isBusy && (
        <Text variant="subBody">
          Finding the other computer through Tor: this can take a minute or two.
        </Text>
      )}
      {error && <ErrorText error={error} />}
    </Dialog>
  );
});
