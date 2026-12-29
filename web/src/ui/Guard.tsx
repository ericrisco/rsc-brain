// A part of a list that fails to draw takes nothing else with it: in its place it says so. An answer with something the web did
// not expect in one card left the whole screen blank.
import { Component, type ComponentChildren } from 'preact'

type Props = { children: ComponentChildren; instead: ComponentChildren }

export class Guard extends Component<Props, { failed: boolean }> {
  override state = { failed: false }
  static override getDerivedStateFromError() {
    return { failed: true }
  }
  // With other data, it is tried again.
  override componentDidUpdate(was: Props) {
    if (this.state.failed && was.children !== this.props.children) this.setState({ failed: false })
  }
  render() {
    return this.state.failed ? this.props.instead : this.props.children
  }
}
