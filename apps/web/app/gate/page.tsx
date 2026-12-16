import GateForm from "./gate-form";

/** Password wall shown by middleware to anyone without the gate cookie.
 * Deliberately says nothing about what the app is. */
export default function GatePage() {
  return (
    <div className="loginwrap">
      <div className="logincard">
        <h1>Restricted</h1>
        <p>Enter the access password to continue.</p>
        <GateForm />
      </div>
    </div>
  );
}
